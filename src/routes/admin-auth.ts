import { Router } from 'express';
import crypto from 'crypto';
import { config } from '../config';
import { requireAdmin } from '../middleware/require-admin';
import { upload } from '../lib/upload';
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
  const ip = clientIp(req);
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

  const { password } = req.body || {};
  if (!config.adminPassword) {
    return res.status(500).json({ error: 'Admin password not configured' });
  }
  if (safeEqual(String(password || ''), config.adminPassword)) {
    req.session.isAdmin = true;
    return res.json({ ok: true });
  }
  res.status(401).json({ error: 'Wrong password' });
});

adminAuthRouter.post('/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

adminAuthRouter.get('/me', (req, res) => {
  res.json({ isAdmin: !!(req.session && req.session.isAdmin) });
});

// Upload an image (admin only). purpose=car -> /images/cars/, purpose=hero -> /images/hero/
// On Vercel the image goes to Supabase Storage and `path` is an absolute URL.
adminAuthRouter.post('/upload', requireAdmin, upload.single('image'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No image uploaded' });
  }
  const purpose: UploadPurpose = req.body && req.body.purpose === 'hero' ? 'hero' : 'car';
  try {
    const path = await storeUpload(req.file, purpose);
    res.status(201).json({ path });
  } catch (err) {
    console.error('[upload] failed to store image:', (err as Error).message);
    res.status(500).json({ error: 'Failed to store image' });
  }
});