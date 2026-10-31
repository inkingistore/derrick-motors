import { Router } from 'express';
import { db } from '../db';
import { requireAdmin } from '../middleware/require-admin';
import { invalidateCarCache } from '../services/inventory';
import { isOwnedImage, removeStoredImages } from '../lib/storage';
import { availabilityNoteFor, withdrawnCarIds } from '../services/crm-publish';
import {
  FinancingValidationError,
  normalizeFinancing,
  withFinancingSummary,
} from '../services/financing';

export const carsRouter = Router();

const VALID_STATUS = new Set(['available', 'reserved', 'sold']);

function optStr(v: unknown): string {
  if (v === undefined || v === null) return '';
  return String(v).trim();
}

function optNumStr(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

function optBool(v: unknown): boolean {
  return v === true || v === 'true' || v === 1 || v === '1' || v === 'on';
}

/** Returns a valid status, or undefined to keep the current value / omit. */
function parseStatus(v: unknown): 'available' | 'reserved' | 'sold' | undefined {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return undefined;
  if (!VALID_STATUS.has(s)) return undefined;
  return s as 'available' | 'reserved' | 'sold';
}

/** Optional free-text fields stored alongside the core listing fields. */
const TEXT_FIELDS = [
  'fuel',
  'transmission',
  'body',
  'mileage',
  'color',
  'brand',
  'condition',
  'description',
  'notes',
  'notesExtra',
  'keywords',
] as const;

function textFields(body: Record<string, unknown>): Partial<Record<(typeof TEXT_FIELDS)[number], string>> {
  const out: Partial<Record<(typeof TEXT_FIELDS)[number], string>> = {};
  for (const key of TEXT_FIELDS) {
    const v = body[key];
    if (v !== undefined && v !== null && v !== '') out[key] = String(v).trim();
  }
  return out;
}

carsRouter.get('/', async (_req, res) => {
  const cars = await db.cars.all();
  // OD-14 (W-A): a listing whose model has been withdrawn leaves the catalog
  // feed, but its row is kept and its `status` is never written (C31). A car with
  // no publication record is never in this set, so every pre-existing listing is
  // returned exactly as before.
  const withdrawn = await withdrawnCarIds();
  const visible = withdrawn.size ? cars.filter((car) => !withdrawn.has(car.id)) : cars;

  // OD-1 (Option 1A): attach the derived availability caution where the listing's
  // representative offer is not fresh. Additive and conditional — a car with no
  // publication record omits the field, so existing cars render unchanged.
  const withCaution = await Promise.all(
    visible.map(async (car) => {
      const note = await availabilityNoteFor(car.id);
      return withFinancingSummary(note ? { ...car, availabilityNote: note } : car);
    })
  );

  res.json({ cars: withCaution });
});

/**
 * A single listing by id.
 *
 * Exists so `/car/:id` keeps resolving for a withdrawn listing (OD-14, W-A): the
 * catalog feed excludes it, but the detail page must still render an explicit "no
 * longer offered" state rather than 404. Returns the car with a `withdrawn` flag
 * when its model is withdrawn; a car with no publication record is never flagged.
 */
carsRouter.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid id' });
  }
  const car = await db.cars.get(id);
  if (!car) {
    return res.status(404).json({ error: 'Car not found' });
  }

  const withdrawn = await withdrawnCarIds();
  const isWithdrawn = withdrawn.has(car.id);
  const note = await availabilityNoteFor(car.id);
  const payload = withFinancingSummary({
    ...car,
    ...(isWithdrawn ? { withdrawn: true } : {}),
    ...(note ? { availabilityNote: note } : {}),
  });
  res.json({ car: payload });
});

carsRouter.post('/', requireAdmin, async (req, res) => {
  const body: Record<string, unknown> = req.body || {};
  const { name, category, price } = body;
  if (!name || !category || !price) {
    return res.status(400).json({ error: 'Name, category and price are required' });
  }

  const status = parseStatus(body.status);
  if (body.status !== undefined && body.status !== null && body.status !== '' && !status) {
    return res.status(400).json({ error: 'Status must be one of: available, reserved, sold' });
  }

  const galleryArr = Array.isArray(body.gallery)
    ? body.gallery.filter((p: unknown) => typeof p === 'string' && p.trim())
    : [];

  // Parse + validate financing (server is the source of truth for money).
  let financing = undefined;
  if (body.financing && typeof body.financing === 'object') {
    try {
      financing = normalizeFinancing(body.financing);
    } catch (err) {
      if (err instanceof FinancingValidationError) {
        return res.status(400).json({ error: err.message });
      }
      throw err;
    }
  }

  const car = {
    id: await db.cars.nextId(),
    name: String(name).trim(),
    category: String(category).trim(),
    price: Number(price) || 0,
    year: body.year ? Number(body.year) || null : null,
    location: optNumStr(body.location),
    range: optStr(body.range),
    battery: optStr(body.battery),
    badge: optStr(body.badge),
    image: optStr(body.image) || galleryArr[0] || '',
    gallery: galleryArr,
    ...(status ? { status } : {}),
    ...(body.featured !== undefined ? { featured: optBool(body.featured) } : {}),
    ...textFields(body),
    ...(financing ? { financing } : {}),
  };

  await db.cars.insert(car);
  invalidateCarCache();
  res.status(201).json({ car });
});

carsRouter.put('/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const existing = await db.cars.get(id);
  if (!existing) {
    return res.status(404).json({ error: 'Car not found' });
  }

  const body: Record<string, unknown> = req.body || {};
  const updated = { ...existing };

  if (body.name !== undefined) updated.name = String(body.name).trim();
  if (body.category !== undefined) updated.category = String(body.category).trim();
  if (body.price !== undefined) updated.price = Number(body.price) || 0;
  if (body.year !== undefined) updated.year = body.year ? Number(body.year) || null : null;
  if (body.location !== undefined) updated.location = optNumStr(body.location);
  if (body.range !== undefined) updated.range = optStr(body.range);
  if (body.battery !== undefined) updated.battery = optStr(body.battery);
  if (body.badge !== undefined) updated.badge = optStr(body.badge);
  if (body.image !== undefined) updated.image = optStr(body.image);

  if (body.status !== undefined && body.status !== null && body.status !== '') {
    const status = parseStatus(body.status);
    if (!status) {
      return res.status(400).json({ error: 'Status must be one of: available, reserved, sold' });
    }
    updated.status = status;
  }
  if (body.featured !== undefined) updated.featured = optBool(body.featured);

  for (const [key, value] of Object.entries(textFields(body))) {
    updated[key as (typeof TEXT_FIELDS)[number]] = value;
  }

  if (body.financing !== undefined) {
    if (body.financing && typeof body.financing === 'object') {
      try {
        updated.financing = normalizeFinancing(body.financing);
      } catch (err) {
        if (err instanceof FinancingValidationError) {
          return res.status(400).json({ error: err.message });
        }
        throw err;
      }
    } else {
      updated.financing = undefined;
    }
  }

  if (Array.isArray(body.gallery)) {
    const oldGallery = Array.isArray(updated.gallery) ? updated.gallery : [];
    updated.gallery = body.gallery.filter((p: unknown) => typeof p === 'string');
    const newSet = new Set(updated.gallery);
    await removeStoredImages(oldGallery.filter((p) => isOwnedImage(p) && !newSet.has(p)));
  }

  // A listing should always have a main photo: fall back to the first gallery
  // image when none is set (for example, when a photo upload had not finished
  // before the car was saved).
  if (!updated.image && Array.isArray(updated.gallery) && updated.gallery.length) {
    updated.image = updated.gallery[0];
  }

  // Deleting or replacing the main photo must also release its stored copy when
  // it is no longer used anywhere else on the listing.
  const referenced = new Set<string>(
    [updated.image, ...(Array.isArray(updated.gallery) ? updated.gallery : [])].filter(
      (ref): ref is string => typeof ref === 'string' && ref !== ''
    )
  );
  const previousImage = existing.image;
  if (previousImage && isOwnedImage(previousImage) && !referenced.has(previousImage)) {
    await removeStoredImages([previousImage]);
  }

  const saved = await db.cars.update(id, updated);
  invalidateCarCache();
  res.json({ car: saved });
});

carsRouter.delete('/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const removed = await db.cars.get(id);
  if (!removed) {
    return res.status(404).json({ error: 'Car not found' });
  }

  await db.cars.remove(id);
  invalidateCarCache();

  // Best effort: clean up images only from this deployment's own storage
  // (local uploads or our Supabase objects); remote scraped URLs are kept.
  const imageRefs: Array<string | undefined> = [
    removed.image,
    ...(Array.isArray(removed.gallery) ? removed.gallery : []),
  ];
  const refsToRemove = imageRefs.filter(
    (p): p is string => typeof p === 'string' && isOwnedImage(p)
  );
  await removeStoredImages(refsToRemove);

  res.json({ ok: true });
});