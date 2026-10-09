import { Router } from 'express';
import path from 'path';
import crypto from 'crypto';
import { config } from '../config';
import { requireAdmin } from '../middleware/require-admin';
import { upload } from '../lib/upload';
import { resizeToWidth } from '../lib/resize';
import { storeUpload, type UploadPurpose } from '../lib/storage';
import { consumeRateLimit, clientIp } from '../lib/rate-limit';

export const adminAuthRouter = Router();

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
      (req as any).__setStatelessSession?.({ isAdmin: true });
      if (!(req as any).session?.isAdmin) req.session = { isAdmin: true } as any;
      return res.json({ ok: true });
    }
    res.status(401).json({ error: 'Wrong password' });
  } catch (err) {
    console.error('[admin.login] error:', (err as Error).message, err);
    const detail = req.query && req.query.debug === '1' ? (err as Error).stack || (err as Error).message : undefined;
    res.status(500).json({ error: 'Internal Server Error', ...(detail ? { detail } : {}) });
  }
});

adminAuthRouter.post('/logout', (req, res) => {
  (req as any).__clearStatelessSession?.();
  req.session = {} as any;
  res.json({ ok: true });
});

adminAuthRouter.get('/me', (req, res) => {
  res.json({ isAdmin: !!(req.session && req.session.isAdmin) });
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