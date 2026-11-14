// Database barrel. Exposes the shared connection plus namespaced collections
// (`db.cars`, `db.leads`, `db.settings`) so the rest of the app reads like the
// original JSON-backed helpers while living behind one driver: SQLite locally,
// Supabase PostgreSQL in production.

import path from 'path';
import fs from 'fs';
import { sql, DB_PATH } from './db/connection';
import { cars } from './db/cars';
import { leads } from './db/leads';
import { settings, DEFAULT_CATEGORIES } from './db/settings';
import { scrapedSites } from './db/scraped-sites';
import * as charging from './db/charging';

export const carsNamespace = cars;
export const leadsNamespace = leads;

// Namespace object matching the legacy `db.cars` / `db.leads` shape used by routes.
export const db = {
  cars,
  leads,
  settings,
  scrapedSites,
  charging,
};

// The repository root. `src/db.ts` compiles to `dist/db.js`, so one level up is
// the checkout in both cases (and never the folder above the checkout, which is
// where the original `../..` pointed).
const ROOT = path.resolve(__dirname, '..');

/**
 * One-time import of the original JSON files (cars/leads/settings) into the
 * database, kept exactly as before: it only runs when the tables are empty and
 * the files exist. Production (Supabase) is seeded separately by
 * `scripts/seed-supabase.ts`, and `data/` is never present on Vercel.
 */
async function migrateFromJson(): Promise<void> {
  if (process.env.SKIP_MIGRATION === '1' || (DB_PATH === ':memory:' && process.env.SKIP_MIGRATION !== '0')) {
    return;
  }
  const dataDir = path.join(ROOT, 'data');
  const carsFile = path.join(dataDir, 'cars.json');
  const leadsFile = path.join(dataDir, 'leads.json');
  const settingsFile = path.join(dataDir, 'settings.json');

  if ((await cars.all()).length === 0 && fs.existsSync(carsFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(carsFile, 'utf8')) as { cars?: unknown[] };
      if (Array.isArray(raw.cars) && raw.cars.length) {
        for (const c of raw.cars) await cars.insert(c as never);
        console.log(`[db] migrated ${raw.cars.length} cars from cars.json`);
      }
    } catch (err) {
      console.error('[db] cars migration failed:', (err as Error).message);
    }
  }

  if ((await leads.all()).length === 0 && fs.existsSync(leadsFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(leadsFile, 'utf8')) as unknown[];
      if (Array.isArray(raw) && raw.length) {
        for (const l of raw) await leads.add(l as never);
        console.log(`[db] migrated ${raw.length} leads from leads.json`);
      }
    } catch (err) {
      console.error('[db] leads migration failed:', (err as Error).message);
    }
  }

  if ((await settings.get('site')) === null && fs.existsSync(settingsFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as Record<string, unknown>;
      await settings.set('site', { ...settings.defaults(), ...raw });
      console.log('[db] migrated settings from settings.json');
    } catch (err) {
      console.error('[db] settings migration failed:', (err as Error).message);
    }
  }
}

/**
 * Resolves once the legacy-JSON import has finished. The HTTP app awaits this
 * before the first request reaches a route, so no handler ever races it.
 */
// Keep initialization failures observable. The HTTP readiness middleware returns
// 503 instead of allowing handlers to run against a partially initialized DB.
export const dbReady: Promise<void> = migrateFromJson();

export {
  cars,
  leads,
  settings,
  scrapedSites,
  charging,
  migrateFromJson,
  DB_PATH,
  sql,
  DEFAULT_CATEGORIES,
};
