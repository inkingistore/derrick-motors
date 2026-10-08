import path from 'path';
import fs from 'fs';

export const ROOT = path.resolve(__dirname, '../..');
export const PUBLIC_DIR = path.join(ROOT, 'public');

/**
 * Everything the app writes lives under DATA_DIR so that a single mounted
 * volume can hold it all. On a host with a persistent disk, point DATA_DIR at
 * that mount and the database, sessions and uploads all persist together.
 */
export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT, 'data');

/** Uploaded photos are configurable so they can live on the same volume. */
export const UPLOAD_DIR = process.env.UPLOAD_DIR
  ? path.resolve(process.env.UPLOAD_DIR)
  : path.join(PUBLIC_DIR, 'images', 'cars');

export const HERO_UPLOAD_DIR = process.env.HERO_UPLOAD_DIR
  ? path.resolve(process.env.HERO_UPLOAD_DIR)
  : path.join(PUBLIC_DIR, 'images', 'hero');

export const SESSION_DIR = process.env.SESSION_DIR
  ? path.resolve(process.env.SESSION_DIR)
  : path.join(DATA_DIR, 'sessions');

export function ensureDirs(): void {
  for (const dir of [DATA_DIR, UPLOAD_DIR, HERO_UPLOAD_DIR, SESSION_DIR]) {
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    } catch (err) {
      // Read-only filesystems (e.g. a serverless function bundle) must not
      // take the whole app down; features degrade individually instead.
      console.warn(`[paths] cannot create directory ${dir}: ${(err as Error).message}`);
    }
  }
}
