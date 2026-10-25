import { Router } from 'express';
import { db } from '../db';
import { requireAdmin } from '../middleware/require-admin';
import { invalidateCarCache, cachedCars } from '../services/inventory';
import * as aiEnrich from '../services/ai-enrich';
import { config } from '../config';

export const enrichRouter = Router();

// AI-enrich one or more cars (fill description, notes, keywords, category, fuel, transmission).
// AI output is stored as suggestions for admin review — it never overwrites verified fields.
enrichRouter.post('/', requireAdmin, async (req, res) => {
  const { cars } = req.body || {};
  const ids = Array.isArray(cars) && cars.length
    ? cars.map(String)
    : (await cachedCars()).map((c) => String(c.id));
  const list = (await cachedCars()).filter((c) => ids.includes(String(c.id)));

  if (!list.length) return res.status(400).json({ error: 'No cars to enrich' });

  try {
    const results = await aiEnrich.enrichCars(list, { provider: config.aiProvider });
    let updated = 0;
    const perCar = await Promise.all(
      results.map(async (r) => {
        if (r.error || !r.enriched) return { id: r.car.id, ok: false, error: r.error || 'No output' };
        const current = await db.cars.get(r.car.id);
        if (!current) return { id: r.car.id, ok: false, error: 'Car not found' };

        // Skip enrichment for published/approved cars to protect verified data
        if (current.status === 'sold' || current.status === 'reserved') {
          return { id: r.car.id, ok: false, error: 'Car is sold or reserved; enrichment skipped' };
        }

        const e = r.enriched;
        const suggestions: typeof current.ai_suggestions = {
          suggestedAt: new Date().toISOString(),
        };
        let hasSuggestions = false;

        // Only add suggestions for fields that have AI output
        // These are stored separately and do NOT overwrite the verified fields
        if (e.description) {
          suggestions.description = String(e.description);
          hasSuggestions = true;
        }
        if (e.notes) {
          suggestions.notes = String(e.notes);
          hasSuggestions = true;
        }
        if (e.keywords) {
          suggestions.keywords = String(e.keywords);
          hasSuggestions = true;
        }
        if (e.categoryGuess) {
          suggestions.categoryGuess = String(e.categoryGuess);
          hasSuggestions = true;
        }
        if (e.fuelGuess) {
          suggestions.fuelGuess = String(e.fuelGuess);
          hasSuggestions = true;
        }
        if (e.transmissionGuess) {
          suggestions.transmissionGuess = String(e.transmissionGuess);
          hasSuggestions = true;
        }

        if (hasSuggestions) {
          current.ai_suggestions = suggestions;
          await db.cars.update(r.car.id, current);
          updated++;
        }

        return { id: r.car.id, ok: true, suggestions: hasSuggestions };
      })
    );
    invalidateCarCache();
    res.json({ updated, results: perCar });
  } catch (err) {
    console.error('enrich error:', (err as Error).message);
    res.status(500).json({ error: (err as Error).message });
  }
});