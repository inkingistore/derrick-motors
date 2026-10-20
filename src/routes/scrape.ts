import { Router } from 'express';
import * as scraper from '../services/scraper';
import { db } from '../db';
import { requireAdmin } from '../middleware/require-admin';
import { invalidateCarCache } from '../services/inventory';
import type { ScrapedCar } from '../services/scraper';

export const scrapeRouter = Router();

// Scan a car listing URL and return candidates.
scrapeRouter.post('/scan', requireAdmin, async (req, res) => {
  const { url } = req.body || {};
  if (!url || typeof url !== 'string') return res.status(400).json({ error: 'url required' });
  try {
    const result = await scraper.scanCarUrl(url);
    // A scan that returns cars proves the site is worth returning to, even if
    // nothing is imported from it. A scan that finds nothing is not recorded.
    if (result.count) await db.scrapedSites.remember(url, { found: result.count });
    res.json(result);
  } catch (err) {
    console.error('scrape error:', (err as Error).message);
    res.status(500).json({ error: (err as Error).message || 'Scrape failed' });
  }
});

// Import scraped/selected candidates into inventory.
scrapeRouter.post('/import', requireAdmin, async (req, res) => {
  const { items } = req.body || {};
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'items required' });

  const created = [];
  // The site each car came from, so a successful import remembers the website.
  let sourceUrl = '';
  for (const it of items as ScrapedCar[]) {
    if (!it.name) continue;
    if (!sourceUrl && it.url) sourceUrl = String(it.url);
    const yearMatch = String(it.year || it.name || '').match(/\b(19|20)\d{2}\b/);
    const car = {
      name: String(it.name).trim().slice(0, 120),
      id: await db.cars.nextId(),
      category: String(it.category || it.body || 'sedan').toLowerCase(),
      price: Number(it.price) || 0,
      year: yearMatch ? Number(yearMatch[0]) : Number(it.year) || null,
      location: String(it.location || 'Kigali').trim() || null,
      range: String(it.range || ''),
      battery: String(it.battery || ''),
      badge: String(it.badge || ''),
      image: String(it.image || ''),
      gallery: Array.isArray(it.gallery) ? it.gallery : [],
      source_url: String(it.url || ''),
      notes: String(it.notes || ''),
      status: 'available' as const,
    };
    const saved = await db.cars.insert(car);
    created.push(saved);
  }
  invalidateCarCache();
  // Remember the website when cars actually landed. A scan of the same URL has
  // already recorded it; this adds the cars that were imported.
  if (created.length && sourceUrl) {
    await db.scrapedSites.remember(sourceUrl, { imported: created.length, found: created.length });
  }
  res.status(201).json({ imported: created.length, cars: created });
});

// The websites cars have been successfully scraped from.
scrapeRouter.get('/sites', requireAdmin, async (_req, res) => {
  res.json({ sites: await db.scrapedSites.all() });
});

/**
 * Reconstructs site history from the cars already in stock.
 *
 * The table only records scrapes from the moment it was added, so any earlier
 * work is invisible. This reads `source_url` off every car — the page a car was
 * actually listed on — and seeds the history with the hosts it finds. It is an
 * inference from car records, not a recovered log, and entries are marked as
 * such; a site that was scraped but produced nothing cannot be recovered,
 * because it left no trace to read.
 */
scrapeRouter.post('/sites/backfill', requireAdmin, async (_req, res) => {
  try {
    const cars = await db.cars.all();
    const result = await db.scrapedSites.backfillFromCars(cars);
    res.json({ ...result, sites: await db.scrapedSites.all() });
  } catch (err) {
    console.error('backfill error:', (err as Error).message);
    res.status(500).json({ error: (err as Error).message || 'Backfill failed' });
  }
});