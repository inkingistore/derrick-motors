import path from 'path';
import fs from 'fs';

export const ROOT = path.resolve(__dirname, '../..');
export const PUBLIC_DIR = path.join(ROOT, 'public');

/**
 * Everything the app writes lives under DATA_DIR so that a single mounted
 * volume can hold it all. On a host with a persistent disk, point DATA_DIR at
 * that mount and the database, sessions and uploads all persist together.
 */
const isServerless = !!(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.FUNCTIONS_EMULATOR);
const TMP = isServerless ? '/tmp' : ROOT;

export let DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(isServerless ? '/tmp' : ROOT, 'data');

/** Uploaded photos are configurable so they can live on the same volume. */
export let UPLOAD_DIR = process.env.UPLOAD_DIR
  ? path.resolve(process.env.UPLOAD_DIR)
  : (isServerless ? path.join('/tmp', 'derrick-motors', 'uploads-cars') : path.join(PUBLIC_DIR, 'images', 'cars'));

export let HERO_UPLOAD_DIR = process.env.HERO_UPLOAD_DIR
  ? path.resolve(process.env.HERO_UPLOAD_DIR)
  : (isServerless ? path.join('/tmp', 'derrick-motors', 'uploads-hero') : path.join(PUBLIC_DIR, 'images', 'hero'));

/**
 * Private offer-photo uploads (OD-4 / P1). Deliberately **outside** `public/`,
 * so nothing served by the static file handler can reach a dealer's photo in
 * development. In production these bytes live in the private Supabase `offers`
 * bucket instead; this directory is only the local-development fallback.
 */
export let OFFER_UPLOAD_DIR = process.env.OFFER_UPLOAD_DIR
  ? path.resolve(process.env.OFFER_UPLOAD_DIR)
  : (isServerless ? path.join('/tmp', 'derrick-motors', 'uploads-offers') : path.join(DATA_DIR, 'images', 'offers'));

export let SESSION_DIR = process.env.SESSION_DIR
  ? path.resolve(process.env.SESSION_DIR)
  : path.join(DATA_DIR, 'sessions');

export function ensureDirs(): void {
  const fallbackBase = '/tmp/derrick-motors';
  try {
    if (!fs.existsSync(fallbackBase)) fs.mkdirSync(fallbackBase, { recursive: true });
  } catch {
    // ignore
  }
  const candidates = [DATA_DIR, UPLOAD_DIR, HERO_UPLOAD_DIR, SESSION_DIR, OFFER_UPLOAD_DIR];
  for (let i = 0; i < candidates.length; i++) {
    const dir = candidates[i];
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    } catch (err) {
      const fallback = path.join(fallbackBase, ['data', 'uploads-cars', 'uploads-hero', 'sessions', 'uploads-offers'][i] || String(i));
      try {
        if (!fs.existsSync(fallback)) fs.mkdirSync(fallback, { recursive: true });
        // redirect
        if (i === 0) DATA_DIR = fallback;
        if (i === 1) UPLOAD_DIR = fallback;
        if (i === 2) HERO_UPLOAD_DIR = fallback;
        if (i === 3) SESSION_DIR = fallback;
        if (i === 4) OFFER_UPLOAD_DIR = fallback;
        console.warn(`[paths] using fallback dir ${fallback} for ${dir}`);
      } catch {
        console.warn(`[paths] cannot create directory ${dir}: ${(err as Error).message}`);
      }
    }
  }
}
