import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { db } from '../db';
import { requireAdmin } from '../middleware/require-admin';
import { invalidateCarCache } from '../services/inventory';
import { PUBLIC_DIR } from '../lib/paths';

export const carsRouter = Router();

carsRouter.get('/', (req, res) => {
  res.json({ cars: db.cars.all() });
});

carsRouter.post('/', requireAdmin, (req, res) => {
  const { name, category, price, range, battery, badge, image, gallery, year, location } = req.body || {};
  if (!name || !category || !price) {
    return res.status(400).json({ error: 'Name, category and price are required' });
  }

  // Only local uploads may be deleted from disk; remote scraped URLs are kept.
  const galleryArr = Array.isArray(gallery)
    ? gallery.filter((p: unknown) => typeof p === 'string' && p.trim())
    : [];

  const car = {
    id: db.cars.nextId(),
    name: String(name).trim(),
    category: String(category).trim(),
    price: Number(price) || 0,
    year: year ? Number(year) || null : null,
    location: String(location || '').trim() || null,
    range: String(range || ''),
    battery: String(battery || ''),
    badge: String(badge || ''),
    image: String(image || ''),
    gallery: galleryArr,
  };

  db.cars.insert(car);
  invalidateCarCache();
  res.status(201).json({ car });
});

carsRouter.put('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const existing = db.cars.get(id);
  if (!existing) {
    return res.status(404).json({ error: 'Car not found' });
  }

  const { name, category, price, range, battery, badge, image, gallery, year, location } = req.body || {};
  const updated = { ...existing };
  if (name !== undefined) updated.name = String(name).trim();
  if (category !== undefined) updated.category = String(category).trim();
  if (price !== undefined) updated.price = Number(price) || 0;
  if (year !== undefined) updated.year = year ? Number(year) || null : null;
  if (location !== undefined) updated.location = String(location || '').trim() || null;
  if (range !== undefined) updated.range = String(range);
  if (battery !== undefined) updated.battery = String(battery);
  if (badge !== undefined) updated.badge = String(badge);
  if (image !== undefined) updated.image = String(image);
  if (Array.isArray(gallery)) {
    const oldGallery = Array.isArray(updated.gallery) ? updated.gallery : [];
    updated.gallery = gallery.filter((p: unknown) => typeof p === 'string');
    const newSet = new Set(updated.gallery);
    for (const p of oldGallery) {
      if (!newSet.has(p) && p.startsWith('/images/cars/')) {
        fs.unlink(path.join(PUBLIC_DIR, p), () => {});
      }
    }
  }

  const saved = db.cars.update(id, updated);
  invalidateCarCache();
  res.json({ car: saved });
});

carsRouter.delete('/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const removed = db.cars.get(id);
  if (!removed) {
    return res.status(404).json({ error: 'Car not found' });
  }

  db.cars.remove(id);
  invalidateCarCache();

  const filesToRemove: string[] = [];
  if (removed.image && removed.image.startsWith('/images/cars/')) {
    filesToRemove.push(removed.image);
  }
  if (Array.isArray(removed.gallery)) {
    for (const p of removed.gallery) {
      if (p.startsWith('/images/cars/')) filesToRemove.push(p);
    }
  }
  for (const p of filesToRemove) {
    fs.unlink(path.join(PUBLIC_DIR, p), () => {});
  }

  res.json({ ok: true });
});