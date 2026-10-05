import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { settings } from '../db/settings';
import { requireAdmin } from '../middleware/require-admin';
import { PUBLIC_DIR } from '../lib/paths';

export const settingsRouter = Router();

settingsRouter.get('/', (_req, res) => {
  res.json(settings.loadSiteSettings());
});

settingsRouter.put('/', requireAdmin, (req, res) => {
  const site = settings.loadSiteSettings();
  const { heroImage } = req.body || {};

  if (heroImage !== undefined && typeof heroImage !== 'string') {
    return res.status(400).json({ error: 'Invalid hero image value' });
  }

  if (heroImage !== undefined) {
    const oldHero = site.heroImage;
    site.heroImage = heroImage;
    if (oldHero && oldHero !== heroImage && oldHero.startsWith('/images/hero/')) {
      const filePath = path.join(PUBLIC_DIR, oldHero);
      fs.unlink(filePath, () => {});
    }
  }

  settings.saveSiteSettings(site);
  res.json(site);
});

// ===== Car categories =====
export const categoriesRouter = Router();

categoriesRouter.get('/', (_req, res) => {
  res.json(settings.loadSiteSettings().categories);
});

categoriesRouter.put('/', requireAdmin, (req, res) => {
  const { categories } = req.body || {};
  if (!Array.isArray(categories)) {
    return res.status(400).json({ error: 'categories must be an array' });
  }
  const clean = [...new Set(categories.map((c: unknown) => String(c).trim().toLowerCase()).filter(Boolean))];
  const site = settings.loadSiteSettings();
  site.categories = clean;
  settings.saveSiteSettings(site);
  res.json(site.categories);
});