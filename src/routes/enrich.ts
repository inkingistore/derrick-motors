import { Router } from 'express';
import { db } from '../db';
import { requireAdmin } from '../middleware/require-admin';
import { invalidateCarCache, cachedCars } from '../services/inventory';
import * as aiEnrich from '../services/ai-enrich';
import { config } from '../config';

export const enrichRouter = Router();

// AI-enrich one or more cars (fill description, notes, keywords, category, fuel, transmission).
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
        if (current) {
          const e = r.enriched;
          if (e.description) current.notes = String(e.description);
          if (e.notes && !current.notesExtra) current.notesExtra = String(e.notes);
          if (e.keywords) current.keywords = String(e.keywords);
          if (e.categoryGuess) current.category = String(e.categoryGuess);
          if (e.fuelGuess) current.fuel = String(e.fuelGuess);
          if (e.transmissionGuess) current.transmission = String(e.transmissionGuess);
          await db.cars.update(r.car.id, current);
          updated++;
        }
        return { id: r.car.id, ok: true };
      })
    );
    invalidateCarCache();
    res.json({ updated, results: perCar });
  } catch (err) {
    console.error('enrich error:', (err as Error).message);
    res.status(500).json({ error: (err as Error).message });
  }
});