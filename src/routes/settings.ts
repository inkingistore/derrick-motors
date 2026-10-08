import { Router } from 'express';
import { settings } from '../db/settings';
import { requireAdmin } from '../middleware/require-admin';
import { isOwnedImage, removeStoredImages } from '../lib/storage';

export const settingsRouter = Router();

settingsRouter.get('/', async (_req, res) => {
  res.json(await settings.loadSiteSettings());
});

settingsRouter.put('/', requireAdmin, async (req, res) => {
  const site = await settings.loadSiteSettings();
  const { heroImage } = req.body || {};

  if (heroImage !== undefined && typeof heroImage !== 'string') {
    return res.status(400).json({ error: 'Invalid hero image value' });
  }

  if (heroImage !== undefined) {
    const oldHero = site.heroImage;
    site.heroImage = heroImage;
    if (oldHero && oldHero !== heroImage) {
      await removeStoredImages(isOwnedImage(oldHero) ? [oldHero] : []);
    }
  }

  await settings.saveSiteSettings(site);
  res.json(site);
});

// ===== Car categories =====
export const categoriesRouter = Router();

categoriesRouter.get('/', async (_req, res) => {
  res.json((await settings.loadSiteSettings()).categories);
});

categoriesRouter.put('/', requireAdmin, async (req, res) => {
  const { categories } = req.body || {};
  if (!Array.isArray(categories)) {
    return res.status(400).json({ error: 'categories must be an array' });
  }
  const clean = [...new Set(categories.map((c: unknown) => String(c).trim().toLowerCase()).filter(Boolean))];
  const site = await settings.loadSiteSettings();
  site.categories = clean;
  await settings.saveSiteSettings(site);
  res.json(site.categories);
});