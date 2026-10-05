import { Router } from 'express';
import { config } from '../config';
import { requireAdmin } from '../middleware/require-admin';
import { upload } from '../lib/upload';

export const adminAuthRouter = Router();

adminAuthRouter.post('/login', (req, res) => {
  const { password } = req.body || {};
  if (!config.adminPassword) {
    return res.status(500).json({ error: 'Admin password not configured' });
  }
  if (password === config.adminPassword) {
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
adminAuthRouter.post('/upload', requireAdmin, upload.single('image'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No image uploaded' });
  }
  const purpose = req.body && req.body.purpose === 'hero' ? 'hero' : 'cars';
  res.status(201).json({ path: `/images/${purpose}/${req.file.filename}` });
});