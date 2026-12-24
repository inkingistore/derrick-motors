import { Router, type Request, type Response } from 'express';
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
import { activity } from '../db/activity';
import { authSessions, createSessionId, parseUserAgent } from '../db/auth-sessions';
import { authRecovery } from '../db/auth-recovery';
import { EMPLOYEE_ROLES, PERMISSION_CATALOG, ROLE_META, roleDefaultPermissions, type EmployeeRole } from '../services/employee-access';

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

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * One login page, one authentication flow. The server resolves the principal
 * solely from the submitted email + password; the client never selects a role
 * or grants itself privileges.
 */
function unifiedLoginHandler(rateLimitNamespace: string) {
  return async (req: Request, res: Response): Promise<any> => {
    try {
      const ip = clientIp(req);
      try {
        const limit = await consumeRateLimit(`${rateLimitNamespace}:${ip}`, config.auth.loginMaxAttempts, config.auth.loginWindowMs);
        if (!limit.allowed) return res.status(429).json({ error: 'Too many login attempts - please wait a few minutes and try again.' });
      } catch (limitErr) {
        console.error('[admin.login] rate limit unavailable:', (limitErr as Error).message);
      }
      const body = req.body || {};
      // Missing email defaults to the Managing Director's registered email for
      // legacy password-only clients; owner identity always comes from OWNER_EMAIL.
      const email = String(body.email == null ? '' : body.email).trim().toLowerCase() || config.ownerEmail;
      const password = String(body.password || '');
      const remember = body.remember;
      if (!email || !password || email.length > 200 || password.length > 200) {
        return res.status(400).json({ error: 'Email and password are required' });
      }
      if (!config.adminPassword) return res.status(500).json({ error: 'Admin password not configured' });

      const userAgent = req.headers['user-agent'] || null;
      const expiresAt = new Date(Date.now() + (remember !== false ? config.sessionTtl : 12 * 60 * 60 * 1000)).toISOString();

      // Owner check first: registered Managing Director email + ADMIN_PASSWORD.
      if (config.ownerEmail && safeEqual(email, config.ownerEmail)) {
        if (!safeEqual(password, config.adminPassword)) {
          await authSessions.logLoginEvent({ principalType: 'owner', principalId: 'owner', email, success: false, failureReason: 'wrong_password', ip, userAgent }).catch(() => undefined);
          return res.status(401).json({ error: 'Wrong password' });
        }
        const sid = createSessionId();
        (req as any).__setStatelessSession?.({ isAdmin: true, principalType: 'owner', principalId: 'owner', sid, remember: remember !== false });
        if (!(req as any).session?.isAdmin) req.session = { isAdmin: true, principalType: 'owner', principalId: 'owner', sid } as any;
        await authSessions.create({ sid, principalType: 'owner', principalId: 'owner', email: config.ownerEmail, role: 'owner', ip, userAgent, expiresAt }).catch((e) => console.error('[admin.login.session]', (e as Error).message));
        await authSessions.logLoginEvent({ principalType: 'owner', principalId: 'owner', email: config.ownerEmail, success: true, ip, userAgent }).catch(() => undefined);
        return res.json({ ok: true, principal: { type: 'owner', id: 'owner', role: 'owner' }, theme: await themeForSession((req as any).session) });
      }

      const employee = await employees.authenticate(email, password);
      if (!employee) {
        await authSessions.logLoginEvent({ principalType: 'employee', email, success: false, failureReason: 'invalid_credentials', ip, userAgent }).catch(() => undefined);
        return res.status(401).json({ error: 'Invalid employee credentials' });
      }
      const sid = createSessionId();
      (req as any).__setStatelessSession?.({ isAdmin: false, employeeId: employee.id, employeeRole: employee.role, authVersion: employee.authVersion, principalType: 'employee', principalId: String(employee.id), sid, remember: remember !== false });
      await authSessions.create({ sid, principalType: 'employee', principalId: String(employee.id), employeeId: employee.id, email: employee.email, role: employee.role, ip, userAgent, expiresAt }).catch((e) => console.error('[admin.login.session]', (e as Error).message));
      await authSessions.logLoginEvent({ principalType: 'employee', principalId: String(employee.id), employeeId: employee.id, email: employee.email, success: true, ip, userAgent }).catch(() => undefined);
      return res.json({
        ok: true,
        employee: { id: employee.id, publicId: employee.publicId, fullName: employee.fullName, email: employee.email, role: employee.role, department: employee.department, position: employee.position },
        principal: { type: 'employee', id: String(employee.id), employeeId: employee.id, role: employee.role },
        theme: await themeForSession((req as any).session),
      });
    } catch (err) {
      console.error('[admin.login] error:', (err as Error).message, err);
      return res.status(500).json({ error: 'Internal Server Error' });
    }
  };
}

adminAuthRouter.post('/login', unifiedLoginHandler('admin-login'));
// Legacy alias to the exact same handler; the frontend always calls /login.
adminAuthRouter.post('/employee-login', unifiedLoginHandler('employee-login'));

adminAuthRouter.post('/logout', async (req, res) => {
  const sid = (req as any).session?.sid;
  if (sid) {
    await authSessions.revoke(String(sid), 'logout', (req as any).session?.isAdmin ? 'owner' : `employee:${(req as any).session?.employeeId || ''}`).catch(() => undefined);
  }
  (req as any).__clearStatelessSession?.();
  req.session = {} as any;
  res.json({ ok: true });
});

adminAuthRouter.get('/me', async (req, res) => {
  const session = (req as any).session || {};
  if (session.sid) {
    try {
      const active = await authSessions.isActive(String(session.sid));
      if (!active) {
        (req as any).__clearStatelessSession?.();
        return res.json({ isAdmin: false, employee: null, principal: null });
      }
      await authSessions.touch(String(session.sid));
    } catch (err) {
      console.error('[admin.me.session]', (err as Error).message);
      // fail closed for sessions that claim a server-side session id
      (req as any).__clearStatelessSession?.();
      return res.json({ isAdmin: false, employee: null, principal: null });
    }
  }
  if (session.isAdmin) {
    const principal = { type: 'owner' as const, id: String(session.principalId || 'owner'), role: 'owner' as const };
    return res.json({ isAdmin: true, employee: null, principal, theme: await themeForSession(session), permissions: ['*'] });
  }
  if (!session.employeeId || !Number.isSafeInteger(session.authVersion)) return res.json({ isAdmin: false, employee: null, principal: null });
  try {
    const valid = await employees.sessionIsValid(session.employeeId, session.authVersion);
    if (!valid) { (req as any).__clearStatelessSession?.(); return res.json({ isAdmin: false, employee: null, principal: null }); }
    const employee = await employees.getById(Number(session.employeeId));
    if (!employee || employee.status !== 'active') { (req as any).__clearStatelessSession?.(); return res.json({ isAdmin: false, employee: null, principal: null }); }
    const permissions = await employees.effectivePermissions(employee);
    const principal = { type: 'employee' as const, id: String(session.principalId || session.employeeId), employeeId: Number(session.employeeId), role: employee.role };
    return res.json({
      isAdmin: false,
      employee: { id: employee.id, publicId: employee.publicId, fullName: employee.fullName, email: employee.email, phone: employee.phone, role: employee.role, status: employee.status, department: employee.department, position: employee.position, profileImagePath: employee.profileImagePath, responsibilities: employee.responsibilities, lastLoginAt: employee.lastLoginAt },
      permissions,
      roleMeta: ROLE_META[employee.role] || null,
      principal,
      theme: await themeForSession(session),
    });
  } catch (err) {
    console.error('[admin.me]', (err as Error).message);
    return res.status(500).json({ error: 'Could not verify session' });
  }
});

adminAuthRouter.get('/my-profile', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (session.isAdmin) return res.json({ isAdmin: true, employee: null, permissions: ['*'] });
  const employee = await employees.getById(Number(session.employeeId));
  if (!employee) return res.status(404).json({ error: 'Employee not found' });
  res.json({ employee, permissions: await employees.effectivePermissions(employee), roleMeta: ROLE_META[employee.role] || null });
});

/** Recent activity attributable to the signed-in owner or employee (never another employee's private data). */
adminAuthRouter.get('/my-activity', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  const actor = session.isAdmin ? 'admin' : `employee:${Number(session.employeeId)}`;
  try {
    const all = await activity.list({ limit: 100 });
    const events = all
      .filter((event) => event.actor === actor)
      .slice(0, 12)
      .map((event) => ({ id: event.id, action: event.action, subjectType: event.subjectType, subjectId: event.subjectId, fromState: event.fromState, toState: event.toState, createdAt: event.createdAt }));
    res.json({ activity: events });
  } catch (err) {
    res.json({ activity: [] });
  }
});

adminAuthRouter.get('/preferences', requireAdmin, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  return res.json({ theme: await themeForSession((req as any).session) });
});

adminAuthRouter.put('/preferences', requireAdmin, async (req, res) => {
  const theme = String(req.body?.theme || '').trim();
  if (!THEME_PREFERENCES.has(theme)) return res.status(400).json({ error: 'Theme must be light, dark or system' });
  try {
    await settings.set(themeKey((req as any).session), theme);
    return res.json({ theme });
  } catch (err) {
    console.error('[admin.preferences.write]', (err as Error).message);
    return res.status(500).json({ error: 'Could not save appearance preference' });
  }
});

const RECOVERY_RATE_MAX = 10;
const RECOVERY_RATE_WINDOW_MS = config.auth.loginWindowMs;

async function allowRecoveryAttempt(req: Request, res: Response, namespace: string): Promise<boolean> {
  try {
    const limit = await consumeRateLimit(`${namespace}:${clientIp(req)}`, RECOVERY_RATE_MAX, RECOVERY_RATE_WINDOW_MS);
    if (!limit.allowed) {
      res.status(429).json({ error: 'Too many recovery attempts - please try again later.' });
      return false;
    }
  } catch (limitErr) {
    console.error('[admin.recovery.rate-limit]', (limitErr as Error).message);
  }
  return true;
}

/** Public: an employee asks to recover their password. Always gives the same response (no email enumeration). */
adminAuthRouter.post('/recovery/request', async (req, res) => {
  if (!(await allowRecoveryAttempt(req, res, 'recovery-request'))) return;
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (email && email.length <= 200) {
    await authRecovery.request(email).catch((e) => console.error('[admin.recovery.request]', (e as Error).message));
  }
  return res.json({
    ok: true,
    message: 'If that email belongs to an active employee, the Managing Director has been notified to verify your identity and issue a single-use recovery code.',
  });
});

/** Public: redeem an owner-issued single-use code and set a new password. */
adminAuthRouter.post('/recovery/complete', async (req, res) => {
  if (!(await allowRecoveryAttempt(req, res, 'recovery-complete'))) return;
  const email = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  const newPassword = String(req.body?.newPassword || '');
  if (!email || email.length > 200 || !code || code.length > 64 || !newPassword) {
    return res.status(400).json({ error: 'Email, recovery code and new password are required' });
  }
  if (newPassword.length < 12 || newPassword.length > 200) {
    return res.status(400).json({ error: 'New password must be at least 12 characters' });
  }
  try {
    if (!(await authRecovery.redeem(email, code, newPassword))) {
      return res.status(401).json({ error: 'Invalid or expired recovery code' });
    }
    return res.json({ ok: true, message: 'Password updated. You can now sign in with your new password.' });
  } catch (err) {
    console.error('[admin.recovery.complete]', (err as Error).message);
    return res.status(401).json({ error: 'Invalid or expired recovery code' });
  }
});

/** Owner-only: recovery requests awaiting identity verification or already issued. */
adminAuthRouter.get('/recovery/requests', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  try {
    return res.json({ requests: await authRecovery.listRequests() });
  } catch (err) {
    console.error('[admin.recovery.list]', (err as Error).message);
    return res.status(500).json({ error: 'Could not load recovery requests' });
  }
});

/** Owner-only: after verifying the employee's identity, issue a single-use code (shown once). */
adminAuthRouter.post('/recovery/requests/:id/issue', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Valid recovery request id is required' });
  try {
    const issued = await authRecovery.issueCode(id, 'owner');
    if (!issued) return res.status(404).json({ error: 'Recovery request is unavailable or expired' });
    // The plaintext code is returned once and never stored or logged.
    return res.json({
      ok: true,
      code: issued.code,
      expiresAt: issued.expiresAt,
      email: issued.email,
      employeeId: issued.employeeId,
      notice: 'Share this code with the employee now. It expires in 15 minutes and cannot be shown again.',
    });
  } catch (err) {
    console.error('[admin.recovery.issue]', (err as Error).message);
    return res.status(500).json({ error: 'Could not issue recovery code' });
  }
});

/** Owner-only: revoke a pending request or an unexpired issued code. */
adminAuthRouter.post('/recovery/requests/:id/revoke', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Valid recovery request id is required' });
  try {
    if (!(await authRecovery.revokeCode(id))) return res.status(404).json({ error: 'Recovery request is unavailable or already closed' });
    return res.json({ ok: true });
  } catch (err) {
    console.error('[admin.recovery.revoke]', (err as Error).message);
    return res.status(500).json({ error: 'Could not revoke recovery request' });
  }
});

// Employee administration is owner-only.
adminAuthRouter.get('/employees', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  try {
    const list = await employees.list();
    const enriched = await Promise.all(list.map(async (employee) => ({ ...employee, permissions: await employees.effectivePermissions(employee), overrides: await employees.getPermissionOverrides(employee.id) })));
    res.json({ employees: enriched, permissionCatalog: PERMISSION_CATALOG, roleMeta: ROLE_META });
  } catch (err) { console.error('[admin.employees.list]', (err as Error).message); res.status(500).json({ error: 'Could not load employees' }); }
});

adminAuthRouter.post('/employees', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  const body = req.body || {};
  const fullName = String(body.fullName || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const phone = body.phone == null ? null : String(body.phone).trim();
  const role = String(body.role || '') as EmployeeRole;
  const password = String(body.password || '');
  const department = body.department == null ? null : String(body.department).trim();
  const position = body.position == null ? null : String(body.position).trim();
  const responsibilities = body.responsibilities == null ? null : String(body.responsibilities).trim();
  if (fullName.length < 2 || fullName.length > 160) return res.status(400).json({ error: 'Full name must be 2-160 characters' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return res.status(400).json({ error: 'A valid email is required' });
  if (!EMPLOYEE_ROLES.includes(role)) return res.status(400).json({ error: 'Invalid employee role' });
  if (password.length < 12 || password.length > 200) return res.status(400).json({ error: 'Password must be at least 12 characters' });
  try {
    const employee = await employees.create({ fullName, email, phone, role, password, department, position, responsibilities });
    return res.status(201).json({ employee });
  } catch (err) {
    const message = String((err as Error).message || '');
    if (/unique|duplicate/i.test(message)) return res.status(409).json({ error: 'An employee with this email already exists' });
    console.error('[admin.employees.create] error:', message);
    return res.status(500).json({ error: 'Could not create employee' });
  }
});

adminAuthRouter.patch('/employees/:id', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Valid employee id is required' });
  const body = req.body || {};
  const patch: any = {};
  if (body.fullName !== undefined) { const v = String(body.fullName).trim(); if (v.length < 2 || v.length > 160) return res.status(400).json({ error: 'Full name must be 2-160 characters' }); patch.fullName = v; }
  if (body.email !== undefined) { const v = String(body.email).trim().toLowerCase(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) || v.length > 200) return res.status(400).json({ error: 'A valid email is required' }); patch.email = v; }
  if (body.phone !== undefined) patch.phone = body.phone == null ? null : String(body.phone).trim();
  if (body.role !== undefined) { const v = String(body.role); if (!EMPLOYEE_ROLES.includes(v as EmployeeRole)) return res.status(400).json({ error: 'Invalid employee role' }); patch.role = v; }
  if (body.department !== undefined) patch.department = body.department == null ? null : String(body.department).trim();
  if (body.position !== undefined) patch.position = body.position == null ? null : String(body.position).trim();
  if (body.responsibilities !== undefined) patch.responsibilities = body.responsibilities == null ? null : String(body.responsibilities).trim();
  if (body.status !== undefined) { const v = String(body.status); if (!['active','suspended','disabled','archived'].includes(v)) return res.status(400).json({ error: 'Invalid status' }); patch.status = v; }
  try {
    const employee = await employees.update(id, patch);
    if (!employee) return res.status(404).json({ error: 'Employee not found' });
    return res.json({ employee });
  } catch (err) {
    const message = String((err as Error).message || '');
    if (/unique|duplicate/i.test(message)) return res.status(409).json({ error: 'An employee with this email already exists' });
    console.error('[admin.employees.update]', message);
    return res.status(500).json({ error: 'Could not update employee' });
  }
});

adminAuthRouter.patch('/employees/:id/status', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  const id = Number(req.params.id);
  const status = req.body?.status;
  if (!Number.isSafeInteger(id) || id < 1 || !['active', 'disabled', 'suspended', 'archived'].includes(status)) return res.status(400).json({ error: 'Valid employee id and status are required' });
  try { const employee = await employees.setStatus(id, status); if (!employee) return res.status(404).json({ error: 'Employee not found' }); if (status !== 'active') await authSessions.revokeAllForEmployee(id, `status_${status}`, 'owner').catch(() => undefined); return res.json({ employee }); } catch (err) { console.error('[admin.employees.status]', (err as Error).message); return res.status(500).json({ error: 'Could not update employee status' }); }
});

adminAuthRouter.post('/employees/:id/reset-password', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  const id = Number(req.params.id);
  const password = String(req.body?.password || '');
  if (!Number.isSafeInteger(id) || id < 1 || password.length < 12 || password.length > 200) return res.status(400).json({ error: 'Valid employee id and a password of at least 12 characters are required' });
  try { const changed = await employees.resetPassword(id, password); if (!changed) return res.status(404).json({ error: 'Employee not found' }); await authSessions.revokeAllForEmployee(id, 'password_reset', 'owner').catch(() => undefined); return res.json({ ok: true }); } catch (err) { console.error('[admin.employees.password]', (err as Error).message); return res.status(500).json({ error: 'Could not reset employee password' }); }
});

adminAuthRouter.post('/employees/:id/archive', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Valid employee id is required' });
  try { const ok = await employees.archive(id, 'owner'); if (!ok) return res.status(404).json({ error: 'Employee not found' }); await authSessions.revokeAllForEmployee(id, 'archived', 'owner').catch(() => undefined); return res.json({ ok: true }); } catch (err) { console.error('[admin.employees.archive]', (err as Error).message); return res.status(500).json({ error: 'Could not archive employee' }); }
});

adminAuthRouter.delete('/employees/:id', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Valid employee id is required' });
  try {
    const result = await employees.deleteIfUnreferenced(id);
    if (result.reason === 'not_found') return res.status(404).json({ error: 'Employee not found' });
    if (result.reason === 'referenced') {
      return res.status(409).json({
        error: 'Cannot permanently delete this employee because linked records exist. Archive or deactivate the account instead.',
        refs: result.refs || {},
      });
    }
    return res.json({ ok: true, deleted: true });
  } catch (err) {
    console.error('[admin.employees.delete]', (err as Error).message);
    return res.status(500).json({ error: 'Could not delete employee. Archive or deactivate instead.' });
  }
});

adminAuthRouter.get('/employees/:id/permissions', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Valid employee id is required' });
  try {
    const employee = await employees.getById(id);
    if (!employee) return res.status(404).json({ error: 'Employee not found' });
    const overrides = await employees.getPermissionOverrides(id);
    const effective = await employees.effectivePermissions(employee);
    return res.json({ employee, defaults: roleDefaultPermissions(employee.role), overrides, effective, catalog: PERMISSION_CATALOG });
  } catch (err) { console.error('[admin.employees.permissions]', (err as Error).message); return res.status(500).json({ error: 'Could not load permissions' }); }
});

adminAuthRouter.put('/employees/:id/permissions', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Valid employee id is required' });
  const body = req.body || {};
  const overrides = body.overrides;
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return res.status(400).json({ error: 'overrides object is required' });
  const catalog = new Set(PERMISSION_CATALOG.map((p) => p.key));
  for (const key of Object.keys(overrides)) {
    if (!catalog.has(key)) return res.status(400).json({ error: `Invalid permission: ${key}` });
  }
  try {
    const employee = await employees.getById(id);
    if (!employee) return res.status(404).json({ error: 'Employee not found' });
    const normalized: Record<string, boolean | null> = {};
    for (const [perm, value] of Object.entries(overrides)) {
      normalized[perm] = (value === null || value === undefined) ? null : !!value;
    }
    await employees.replacePermissionOverrides(id, normalized, 'owner');
    return res.json({ ok: true, effective: await employees.effectivePermissions(employee) });
  } catch (err) { console.error('[admin.employees.permissions.update]', (err as Error).message); return res.status(500).json({ error: 'Could not update permissions' }); }
});

// Employee may view and revoke only their own sessions.
adminAuthRouter.get('/my-sessions', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (session.isAdmin) return res.json({ sessions: [] });
  try { res.json({ sessions: await authSessions.listForEmployee(Number(session.employeeId), 50, session.sid || null) }); }
  catch (err) { console.error('[admin.my-sessions]', (err as Error).message); res.status(500).json({ error: 'Could not load your sessions' }); }
});

adminAuthRouter.post('/my-sessions/revoke-all', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (session.isAdmin) return res.json({ ok: true, revoked: 0 });
  const revoked = await authSessions.revokeAllForEmployee(Number(session.employeeId), 'self_revoke_all', `employee:${Number(session.employeeId)}`).catch(() => 0);
  (req as any).__clearStatelessSession?.();
  req.session = {} as any;
  res.json({ ok: true, revoked });
});

// ---- Session & login monitoring (owner-only) ----
adminAuthRouter.get('/sessions', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  try {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit || 200)));
    const sessions = await authSessions.listForAdmin(limit, (req as any).session?.sid || null);
    res.json({ sessions });
  } catch (err) { console.error('[admin.sessions]', (err as Error).message); res.status(500).json({ error: 'Could not load sessions' }); }
});

adminAuthRouter.get('/login-events', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  try {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit || 100)));
    res.json({ events: await authSessions.listLoginEvents(limit) });
  } catch (err) { console.error('[admin.login-events]', (err as Error).message); res.status(500).json({ error: 'Could not load login events' }); }
});

adminAuthRouter.post('/sessions/:id/revoke', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Valid session id is required' });
  try {
    const ok = await authSessions.revokeById(id, 'admin_revoke', 'owner');
    res.json({ ok });
  } catch (err) { console.error('[admin.sessions.revoke]', (err as Error).message); res.status(500).json({ error: 'Could not revoke session' }); }
});

adminAuthRouter.post('/employees/:id/revoke-sessions', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Owner access required' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Valid employee id is required' });
  try {
    const revoked = await authSessions.revokeAllForEmployee(id, 'admin_revoke_all', 'owner');
    res.json({ ok: true, revoked });
  } catch (err) { console.error('[admin.sessions.revoke-all]', (err as Error).message); res.status(500).json({ error: 'Could not revoke sessions' }); }
});

// Upload an image (admin only). purpose=car -> /images/cars/, purpose=hero -> /images/hero/
adminAuthRouter.post('/upload', requireAdmin, upload.single('image'), async (req, res) => {
  if (!(req as any).session?.isAdmin) {
    const emp = await employees.getById(Number((req as any).session?.employeeId));
    if (!emp || !(await employees.hasPermission(emp, 'cars.write'))) {
      return res.status(403).json({ error: 'Forbidden', message: 'Your employee role does not allow uploading media.' });
    }
  }
  if (!req.file) return res.status(400).json({ error: 'No image uploaded' });
  const purpose: UploadPurpose = req.body && req.body.purpose === 'hero' ? 'hero' : 'car';
  const requestedWidth = req.body && typeof req.body.resize === 'string' ? Number.parseInt(req.body.resize, 10) : NaN;
  let buffer = req.file.buffer;
  let mimetype = req.file.mimetype;
  let ext = path.extname(req.file.originalname).toLowerCase();
  if (Number.isInteger(requestedWidth) && requestedWidth > 0 && requestedWidth <= 4096) {
    const resized = await resizeToWidth(buffer, requestedWidth);
    if (resized) { buffer = resized.buffer; mimetype = resized.mimetype; ext = `.${resized.ext}`; }
  }
  try {
    const storedPath = await storeUpload({ originalname: `upload${ext}`, buffer, mimetype }, purpose);
    res.status(201).json({ path: storedPath });
  } catch (err) {
    console.error('[upload] failed to store image:', (err as Error).message, err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to store image' });
  }
});

