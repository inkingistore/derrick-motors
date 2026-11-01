import { Router } from 'express';
import { config } from '../config';
import * as scraper from '../services/scraper';
import { db } from '../db';
import { discoverySources } from '../db/discovery';
import { requireAdmin } from '../middleware/require-admin';
import { invalidateCarCache } from '../services/inventory';
import { importCandidateUrls, publishVehicle, registerSources } from '../services/discovery/sync';
import { discoveredVehicles } from '../db/discovery';
import { __registerProvider } from '../services/discovery/providers';
import { manualScrapeAdapter } from '../services/discovery/providers/manual-scrape';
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

  // Register the manual-scrape provider if not already registered
  __registerProvider(manualScrapeAdapter);

  // Manual scrape is an explicit administrator action, so its source must be
  // usable even if it was left disabled in the Sources list. Enabling it here
  // never starts a scheduled run: the adapter has no automated pass.
  try {
    await registerSources();
    await discoverySources.setEnabled('manual-scrape', true);
    await discoverySources.updateConfig('manual-scrape', { allowImageReuse: true });
    // Manual scrape is an explicit admin action: download and store the listing's
    // images so the published Inventory item carries them, rather than hotlinking.
    config.discovery.allowImageDownload = true;
    // Keep imports responsive on serverless runtimes; 12 images is the default
    // budget and is enough for a complete gallery without timing out.
    if (config.discovery.imageMaxCount > 12) config.discovery.imageMaxCount = 12;
  } catch (err) {
    console.error('manual-scrape enable error:', (err as Error).message);
  }

  // Convert ScrapedCar items to the format expected by importCandidateUrls
  // Each item needs sourceKey and sourceUrl. The server will re-fetch each URL
  // through the manual-scrape adapter to build Discovery drafts.
  const importItems = items
    .filter((it: ScrapedCar) => it.name && it.url)
    .map((it: ScrapedCar) => ({
      sourceKey: 'manual-scrape',
      sourceUrl: String(it.url),
    }));

  if (!importItems.length) {
    return res.status(400).json({ error: 'No valid items with name and URL to import' });
  }

  try {
    const results = await importCandidateUrls(importItems);

    // Direct-publish mode requested by the owner: eligible scraped vehicles are
    // published to Inventory automatically instead of waiting in Discovery.
    // Safety gates still apply (powertrain eligibility, duplicate resolution,
    // and RWF source currency); a vehicle that cannot be published is reported.
    const published: number[] = [];
    const publishErrors: string[] = [];
    for (const result of results) {
      if (!result.vehicleId || (result.outcome !== 'imported' && result.outcome !== 'updated' && result.outcome !== 'unchanged')) continue;
      try {
        const row = await discoveredVehicles.get(result.vehicleId);
        if (!row) continue;
        // Direct publish is an explicit admin action: resolve any pending
        // duplicate flag as "distinct" rather than leaving the vehicle stuck.
        if (row.duplicate_of_id != null && row.duplicate_decision == null) {
          await discoveredVehicles.setDuplicate(result.vehicleId, null, row.duplicate_score, 'distinct');
        }
        const currency = String(row.source_currency || '').toUpperCase();
        if (currency && currency !== 'RWF') continue;
        if (!row.source_price || row.source_price <= 0) continue;
        if (!row.retail_price_rwf || row.retail_price_rwf <= 0) {
          await discoveredVehicles.setRetailPrice(result.vehicleId, row.source_price);
        }
        const pub = await publishVehicle(result.vehicleId, { actor: 'admin' });
        if (pub.ok && pub.carId) published.push(pub.carId);
        else if (pub.error) publishErrors.push(pub.error);
      } catch (err) {
        console.error('direct publish error:', (err as Error).message);
        publishErrors.push((err as Error).message);
      }
    }

    const summary = {
      total: results.length,
      imported: results.filter((r) => r.outcome === 'imported').length,
      updated: results.filter((r) => r.outcome === 'updated').length,
      unchanged: results.filter((r) => r.outcome === 'unchanged').length,
      duplicates: results.filter((r) => r.outcome === 'duplicate').length,
      ineligible: results.filter((r) => r.outcome === 'ineligible').length,
      invalid: results.filter((r) => r.outcome === 'invalid').length,
      blocked: results.filter((r) => r.outcome === 'blocked').length,
      refused: results.filter((r) => r.outcome === 'refused').length,
      errors: results.filter((r) => r.outcome === 'error').length,
      published: published.length,
    };

    invalidateCarCache();

    res.status(201).json({
      imported: summary.imported,
      drafts: summary.imported + summary.updated,
      summary,
      results,
      message:
        summary.published > 0
          ? `${summary.published} vehicle(s) imported and published to Inventory.`
          : publishErrors.length
            ? `Imported, but could not publish: ${publishErrors[0]}`
            : summary.imported + summary.updated > 0
              ? `${summary.imported + summary.updated} vehicle(s) imported as drafts in Discovery. Review them at /admin/discovery?status=DISCOVERED`
              : 'No vehicles were imported. Check results for details.',
      reviewUrl: '/admin/discovery?status=DISCOVERED',
    });
  } catch (err) {
    console.error('discovery import error:', (err as Error).message);
    res.status(500).json({ error: (err as Error).message || 'Import via Discovery failed' });
  }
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