/**
 * One-off: downscale existing GALLERY photos that are wider than 1600px.
 *
 * Rule (same as future uploads):
 *  - Main car photo(s)  -> left untouched at full quality.
 *  - Hero image         -> untouched.
 *  - Every other file in public/images/cars/ (gallery photos, orphans)
 *    -> downscaled in place to 1600px wide, keeping the same filename, format
 *       and aspect ratio (fit, never cropped).
 *
 * The database is read from a timestamped backup copy (the established safe
 * pattern: WAL-checkpoint first) and is never modified — filenames stay the
 * same, so every reference keeps working.
 *
 * Usage
 * -----
 *   npx tsx scripts/resize-existing-images.ts            # dry run (no writes)
 *   npx tsx scripts/resize-existing-images.ts --apply    # back up + resize
 *
 * Originals are copied to %TEMP%/dm-image-backup-<timestamp>/ before any
 * overwrite so nothing is lost.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { DATA_DIR, PUBLIC_DIR } from '../src/lib/paths';
import { resizeToWidth } from '../src/lib/resize';

const GALLERY_WIDTH = 1600;
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'db.sqlite');
const CARS_DIR = path.join(PUBLIC_DIR, 'images', 'cars');

const applyChanges = process.argv.includes('--apply');

function stamp(): string {
  const d = new Date();
  return (
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}` +
    `${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}` +
    `${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`
  );
}

/** Reads only the `image` fields of every car (main photos) from a backup copy. */
function readMainRefs(): Set<string> {
  const refs = new Set<string>();
  if (!fs.existsSync(DB_PATH)) return refs;

  // 1. Checkpoint any WAL frames into the main file, then work off a copy.
  const checkpoint = new DatabaseSync(DB_PATH);
  try {
    checkpoint.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    checkpoint.close();
  }
  const copy = path.join(os.tmpdir(), `dm-resize-db-${stamp()}.sqlite`);
  fs.copyFileSync(DB_PATH, copy);

  const db = new DatabaseSync(copy);
  try {
    const rows = db.prepare('SELECT data FROM cars').all() as Array<{ data: unknown }>;
    for (const row of rows) {
      if (typeof row.data !== 'string') continue;
      try {
        const car = JSON.parse(row.data);
        if (typeof car.image === 'string' && car.image.startsWith('/images/cars/')) {
          refs.add(car.image);
        }
      } catch {
        /* skip unparseable rows */
      }
    }
  } finally {
    db.close();
    fs.rmSync(copy, { force: true });
  }
  return refs;
}

function kb(bytes: number): string {
  return `${(bytes / 1024).toFixed(0)} KB`;
}

interface Plan {
  file: string;
  width: number;
  height: number;
  beforeBytes: number;
  afterBytes: number;
}

async function main(): Promise<void> {
  const mainRefs = readMainRefs();
  if (!fs.existsSync(CARS_DIR)) {
    console.log('No car images directory found — nothing to do.');
    return;
  }

  const entries = fs
    .readdirSync(CARS_DIR)
    .map((f) => path.join(CARS_DIR, f))
    .filter((f) => fs.statSync(f).isFile() && f.endsWith('.gitkeep') === false);

  const mainFiles: string[] = [];
  const plans: Plan[] = [];
  let skippedSmall = 0;

  for (const file of entries) {
    const ref = `/images/cars/${path.basename(file)}`;
    if (mainRefs.has(ref)) {
      mainFiles.push(file);
      continue; // main photos stay at full quality — never touched
    }
    const beforeBytes = fs.statSync(file).size;
    const meta = await sharp(file, { failOn: 'none' }).metadata();
    const width = meta.width || 0;
    if (!width || width <= GALLERY_WIDTH) {
      skippedSmall += 1;
      continue;
    }
    const out = await resizeToWidth(fs.readFileSync(file), GALLERY_WIDTH);
    plans.push({
      file,
      width,
      height: meta.height || 0,
      beforeBytes,
      afterBytes: out ? out.buffer.length : beforeBytes,
    });
  }

  const totalBefore = plans.reduce((s, p) => s + p.beforeBytes, 0);
  const totalAfter = plans.reduce((s, p) => s + p.afterBytes, 0);

  console.log('Existing car images:');
  for (const f of entries) {
    const role = mainRefs.has(`/images/cars/${path.basename(f)}`) ? 'MAIN (kept full quality)' : 'gallery/other';
    console.log(`  - ${path.basename(f)}  [${role}]`);
  }
  console.log(`\nMain photos kept untouched: ${mainFiles.length}`);
  console.log(`Already <= ${GALLERY_WIDTH}px wide: ${skippedSmall}`);
  console.log(`To resize: ${plans.length}`);

  for (const p of plans) {
    console.log(
      `  ${path.basename(p.file)}: ${p.width}x${p.height}  ${kb(p.beforeBytes)} -> ${kb(p.afterBytes)}`
    );
  }
  if (plans.length) {
    console.log(`\nTotal: ${kb(totalBefore)} -> ${kb(totalAfter)}  (${((100 * totalAfter) / totalBefore).toFixed(0)}% of original size)`);
  }

  if (!applyChanges) {
    if (plans.length) {
      console.log('\n(none of the above was written — re-run with --apply to do it)');
    }
    return;
  }
  if (!plans.length) {
    console.log('Nothing to resize.');
    return;
  }

  // Back up every file that will be overwritten, then resize in place.
  const backupDir = path.join(os.tmpdir(), `dm-image-backup-${stamp()}`);
  fs.mkdirSync(backupDir, { recursive: true });
  for (const p of plans) {
    fs.copyFileSync(p.file, path.join(backupDir, path.basename(p.file)));
  }

  for (const p of plans) {
    const out = await resizeToWidth(fs.readFileSync(p.file), GALLERY_WIDTH);
    if (out) fs.writeFileSync(p.file, out.buffer);
    const nowBytes = fs.statSync(p.file).size;
    console.log(`[done] ${path.basename(p.file)}: ${kb(p.beforeBytes)} -> ${kb(nowBytes)}`);
  }

  console.log(`\nOriginals backed up to:\n  ${backupDir}`);
  console.log('Database was not modified — filenames are unchanged so every reference still works.');
}

main().catch((err) => {
  console.error('resize-existing-images failed:', err);
  process.exit(1);
});