import { Router } from 'express';
import path from 'path';
import crypto from 'crypto';
import { config } from '../config';
import { requireAdmin } from '../middleware/require-admin';
import { upload } from '../lib/upload';
import { resizeToWidth } from '../lib/resize';
import { storeUpload, type UploadPurpose } from '../lib/storage';
import { consumeRateLimit, clientIp } from '../lib/rate-limit';
import { employees } from '../db/employees';
import { settings } from '../db/settings';
import { EMPLOYEE_ROLES, type EmployeeRole } from '../services/employee-access';

export const adminAuthRouter = Router();

const THEME_PREFERENCES = new Set(['light', 'dark', 'system']);
type ThemePreference = 'light' | 'dark' | 'system';

function themeKey(session: any): string {
  return session?.isAdmin ? 'admin.theme.owner' : `admin.theme.employee.${Number(session?.employeeId || 0)}`;
}

async function themeForSession(session: any): Promise<ThemePreference> {
  if (!session?.isAdmin && !session?.employeeId) return 'system';
  try {
    const stored = await settings.get<string>(themeKey(session), 'system');
    return stored && THEME_PREFERENCES.has(stored) ? (stored as ThemePreference) : 'system';
  } catch (err) {
    console.error('[admin.preferences.read]', (err as Error).message);
    return 'system';
  }
}

/**
 * Constant-time password comparison. Both sides are hashed to a fixed size
 * first so `timingSafeEqual` cannot leak the stored length.
 */
function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

adminAuthRouter.post('/login', async (req, res) => {
  try {
    const ip = clientIp(req);
    // Rate limiting is best-effort: if the counter store is unavailable we must
    // still let a legitimate admin in rather than turning every login into a 500.
    try {
      const limit = await consumeRateLimit(
        `admin-login:${ip}`,
        config.auth.loginMaxAttempts,
        config.auth.loginWindowMs
      );
      if (!limit.allowed) {
        return res
          .status(429)
          .json({ error: 'Too many login attempts — please wait a few minutes and try again.' });
      }
    } catch (limitErr) {
      console.error('[admin.login] rate limit unavailable:', (limitErr as Error).message);
    }

    const { password } = req.body || {};
    if (!config.adminPassword) {
      return res.status(500).json({ error: 'Admin password not configured' });
    }
    if (safeEqual(String(password || ''), config.adminPassword)) {
      (req as any).__setStatelessSession?.({ isAdmin: true, principalType: 'owner', principalId: 'owner' });
      if (!(req as any).session?.isAdmin) req.session = { isAdmin: true, principalType: 'owner', principalId: 'owner' } as any;
      return res.json({
        ok: true,
        principal: { type: 'owner', id: 'owner', role: 'owner' },
        theme: await themeForSession((req as any).session),
      });
    }
    res.status(401).json({ error: 'Wrong password' });
  } catch (err) {
    console.error('[admin.login] error:', (err as Error).message, err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

adminAuthRouter.post('/logout', (req, res) => {
  (req as any).__clearStatelessSession?.();
  req.session = {} as any;
  res.json({ ok: true });
});

adminAuthRouter.get('/me', async (req, res) => {
  const session = (req as any).session || {};
  if (session.isAdmin) {
    const principal = { type: 'owner' as const, id: String(session.principalId || 'owner'), role: 'owner' as const };
    return res.json({ isAdmin: true, employee: null, principal, theme: await themeForSession(session) });
  }
  if (!session.employeeId || !Number.isSafeInteger(session.authVersion)) return res.json({ isAdmin: false, employee: null, principal: null });
  try {
    const valid = await employees.sessionIsValid(session.employeeId, session.authVersion);
    if (!valid) { (req as any).__clearStatelessSession?.(); return res.json({ isAdmin: false, employee: null, principal: null }); }
    const principal = {
      type: 'employee' as const,
      id: String(session.principalId || session.employeeId),
      employeeId: Number(session.employeeId),
      role: String(session.employeeRole || ''),
    };
    return res.json({ isAdmin: false, employee: { id: session.employeeId, role: session.employeeRole }, principal, theme: await themeForSession(session) });
  } catch (err) {
    console.error('[admin.me]', (err as Error).message);
    return res.status(500).json({ error: 'Could not verify session' });
  }
});

// Appearance is a personal preference: the identity comes from the session and
// callers can never read or write another account's theme.
adminAuthRouter.get('/preferences', requireAdmin, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  return res.json({ theme: await themeForSession((req as any).session) });
});

adminAuthRouter.put('/preferences', requireAdmin, async (req, res) => {
  const theme = String(req.body?.theme || '').trim();
  if (!THEME_PREFERENCES.has(theme)) {
    return res.status(400).json({ error: 'Theme must be light, dark or system' });
  }
  try {
    await settings.set(themeKey((req as any).session), theme);
    return res.json({ theme });
  } catch (err) {
    console.error('[admin.preferences.write]', (err as Error).message);
    return res.status(500).json({ error: 'Could not save appearance preference' });
  }
});

// Employee login is separate from the owner's legacy ADMIN_PASSWORD login.
adminAuthRouter.post('/employee-login', async (req, res) => {
  try {
    const ip = clientIp(req);
    // Rate limiting is best-effort: if the counter store is unavailable we must
    // still let a legitimate employee in rather than turning every login into a 500.
    try {
      const limit = await consumeRateLimit(`employee-login:${ip}`, config.auth.loginMaxAttempts, config.auth.loginWindowMs);
      if (!limit.allowed) return res.status(429).json({ error: 'Too many login attempts — please wait a few minutes and try again.' });
    } catch (limitErr) {
      console.error('[admin.employee-login] rate limit unavailable:', (limitErr as Error).message);
    }
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password || email.length > 200 || password.length > 200) return res.status(400).json({ error: 'Email and password are required' });
    const employee = await employees.authenticate(email, password);
    if (!employee) return res.status(401).json({ error: 'Invalid employee credentials' });
    (req as any).__setStatelessSession?.({
      isAdmin: false,
      employeeId: employee.id,
      employeeRole: employee.role,
      authVersion: employee.authVersion,
      principalType: 'employee',
      principalId: String(employee.id),
    });
    return res.json({
      ok: true,
      employee: { id: employee.id, publicId: employee.publicId, fullName: employee.fullName, email: employee.email, role: employee.role },
      principal: { type: 'employee', id: String(employee.id), employeeId: employee.id, role: employee.role },
      theme: await themeForSession((req as any).session),
    });
  } catch (err) {
    console.error('[admin.employee-login] error:', (err as Error).message);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
});

// Employee administration is owner-only: employees cannot create peers or elevate roles.
adminAuthRouter.get('/employees', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  try { res.json({ employees: await employees.list() }); } catch (err) { console.error('[admin.employees.list]', (err as Error).message); res.status(500).json({ error: 'Could not load employees' }); }
});

adminAuthRouter.post('/employees', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  const body = req.body || {};
  const fullName = String(body.fullName || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const phone = body.phone == null ? null : String(body.phone).trim();
  const role = String(body.role || '') as EmployeeRole;
  const password = String(body.password || '');
  if (fullName.length < 2 || fullName.length > 160) return res.status(400).json({ error: 'Full name must be 2–160 characters' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return res.status(400).json({ error: 'A valid email is required' });
  if (!EMPLOYEE_ROLES.includes(role)) return res.status(400).json({ error: 'Invalid employee role' });
  if (password.length < 12 || password.length > 200) return res.status(400).json({ error: 'Password must be at least 12 characters' });
  try {
    const employee = await employees.create({ fullName, email, phone, role, password });
    return res.status(201).json({ employee });
  } catch (err) {
    const message = String((err as Error).message || '');
    if (/unique|duplicate/i.test(message)) return res.status(409).json({ error: 'An employee with this email already exists' });
    console.error('[admin.employees.create] error:', message);
    return res.status(500).json({ error: 'Could not create employee' });
  }
});

adminAuthRouter.patch('/employees/:id/status', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  const id = Number(req.params.id);
  const status = req.body?.status;
  if (!Number.isSafeInteger(id) || id < 1 || !['active', 'disabled'].includes(status)) return res.status(400).json({ error: 'Valid employee id and status are required' });
  try { const employee = await employees.setStatus(id, status); if (!employee) return res.status(404).json({ error: 'Employee not found' }); return res.json({ employee }); } catch (err) { console.error('[admin.employees.status]', (err as Error).message); return res.status(500).json({ error: 'Could not update employee status' }); }
});

adminAuthRouter.post('/employees/:id/reset-password', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  const id = Number(req.params.id);
  const password = String(req.body?.password || '');
  if (!Number.isSafeInteger(id) || id < 1 || password.length < 12 || password.length > 200) return res.status(400).json({ error: 'Valid employee id and a password of at least 12 characters are required' });
  try { const changed = await employees.resetPassword(id, password); if (!changed) return res.status(404).json({ error: 'Employee not found' }); return res.json({ ok: true }); } catch (err) { console.error('[admin.employees.password]', (err as Error).message); return res.status(500).json({ error: 'Could not reset employee password' }); }
});


// Upload an image (admin only). purpose=car -> /images/cars/, purpose=hero -> /images/hero/
// On Vercel the image goes to Supabase Storage and `path` is an absolute URL.
// A numeric `resize` field (max width in px, e.g. 1600 for gallery photos)
// downscales the image server-side first; the main car photo and hero are
// uploaded without it and always keep their original full quality.
adminAuthRouter.post('/upload', requireAdmin, upload.single('image'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No image uploaded' });
  }
  const purpose: UploadPurpose = req.body && req.body.purpose === 'hero' ? 'hero' : 'car';
  const requestedWidth =
    req.body && typeof req.body.resize === 'string' ? Number.parseInt(req.body.resize, 10) : NaN;

  let buffer = req.file.buffer;
  let mimetype = req.file.mimetype;
  let ext = path.extname(req.file.originalname).toLowerCase();
  if (Number.isInteger(requestedWidth) && requestedWidth > 0 && requestedWidth <= 4096) {
    const resized = await resizeToWidth(buffer, requestedWidth);
    if (resized) {
      buffer = resized.buffer;
      mimetype = resized.mimetype;
      ext = `.${resized.ext}`;
    }
  }

  try {
    const storedPath = await storeUpload({ originalname: `upload${ext}`, buffer, mimetype }, purpose);
    res.status(201).json({ path: storedPath });
  } catch (err) {
    console.error('[upload] failed to store image:', (err as Error).message, err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to store image' });
  }
});