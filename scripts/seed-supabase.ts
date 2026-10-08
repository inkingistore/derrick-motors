/**
 * Export the SQLite database to a Postgres (Supabase) seed script.
 *
 * What it does
 * ------------
 * 1. WAL-checkpoints `data/db.sqlite` and takes a timestamped backup first.
 *    The original file is never modified after that; all reads happen from the
 *    backup copy.
 * 2. Dumps every application table (cars, leads, settings, charging_*) into a
 *    file named `supabase-seed.sql` using the exact DDL the app itself creates
 *    (the SQLite -> Postgres translation from `engineSql()`).
 * 3. With `--upload-images`: uploads local `/images/*` photos to Supabase
 *    Storage and rewrites every car/settings image reference to the new URLs.
 *    Requires SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY.
 * 4. With `--apply`: executes the generated SQL against the database in
 *    SUPABASE_DB_URL (preferred) or DATABASE_URL.
 *
 * Usage
 * -----
 *   npx tsx scripts/seed-supabase.ts                 # write supabase-seed.sql
 *   npx tsx scripts/seed-supabase.ts --upload-images # + upload photos, rewrite refs
 *   npx tsx scripts/seed-supabase.ts --apply         # + run it against Supabase
 *
 * The .sql file can also be pasted into the Supabase SQL editor (no pg client
 * or direct connection needed).
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import pg from 'pg';
import { engineSql } from '../src/db/driver';
import { CORE_DDL } from '../src/db/schema';
import { CHARGING_DDL } from '../src/db/charging-ddl';
import { pgSslFor } from '../src/db/pg-driver';
import { resizeToWidth } from '../src/lib/resize';
import { DATA_DIR, PUBLIC_DIR } from '../src/lib/paths';

const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'db.sqlite');
const OUTPUT = path.join(process.cwd(), 'supabase-seed.sql');
/** Gallery photos are downscaled automatically to this width (fit, no crop). */
const GALLERY_WIDTH = 1600;

const args = new Set(process.argv.slice(2));
const doUploads = args.has('--upload-images');
const doApply = args.has('--apply');

// FK-safe insert order: parents before children, no constraint juggling needed.
const TABLE_ORDER = [
  'cars',
  'leads',
  'settings',
  'charging_data_sources',
  'charging_stations',
  'charging_evses',
  'charging_connectors',
  'charging_tariffs',
  'charging_status',
  'charging_station_claims',
  'charging_sync_runs',
];

const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim();
const SUPABASE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const PG_URL = (process.env.SUPABASE_DB_URL || process.env.DATABASE_URL || '').trim();

/** Dollar-quoted literal: content is exact, no single-quote escaping needed. */
function dq(value: string, idx: number): string {
  const tag = `$seed${idx}$`;
  return `${tag}${value.split(tag).join(' ')}${tag}`;
}

function literal(value: unknown, idx: number): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (typeof value === 'bigint') return value.toString();
  return dq(String(value), idx);
}

interface Row {
  [column: string]: unknown;
}

function stamp(): string {
  const d = new Date();
  return (
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}` +
    `${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}` +
    `${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`
  );
}

function openReadableDb(): DatabaseSync {
  if (!fs.existsSync(DB_PATH)) {
    console.error(`[seed] no database at ${DB_PATH} — nothing to export.`);
    process.exit(1);
  }
  // 1. Checkpoint any WAL frames into the main file (the sanctioned step before
  //    any copy) and take a timestamped backup.
  console.log(`[seed] checkpointing WAL for ${DB_PATH}...`);
  const checkpoint = new DatabaseSync(DB_PATH);
  try {
    checkpoint.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    checkpoint.close();
  }
  const backup = path.join(DATA_DIR, `db.sqlite.backup-${stamp()}`);
  fs.copyFileSync(DB_PATH, backup);
  console.log(`[seed] backup written to ${backup}`);
  // 2. All reads come from the backup copy; the original is never opened again.
  return new DatabaseSync(backup);
}

/** Collects images on local disk under public/images/{cars,hero}. */
function collectLocalImages(): Array<{ localPath: string; ref: string; bucket: string }> {
  const out: Array<{ localPath: string; ref: string; bucket: string }> = [];
  for (const [sub, bucket, refPrefix] of [
    ['cars', 'cars', '/images/cars/'],
    ['hero', 'hero', '/images/hero/'],
  ] as const) {
    const dir = path.join(PUBLIC_DIR, `images/${sub}`);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const full = path.join(dir, f);
      if (fs.statSync(full).isFile()) out.push({ localPath: full, ref: `${refPrefix}${f}`, bucket });
    }
  }
  return out;
}

async function uploadImages(mainCarRefs: Set<string>): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    console.warn('[seed] --upload-images requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY — skipping.');
    return map;
  }
  const client: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const files = collectLocalImages();
  if (!files.length) {
    console.log('[seed] no local images found to upload.');
    return map;
  }
  console.log(`[seed] uploading ${files.length} image(s) to Supabase Storage...`);
  let done = 0;
  const CONCURRENCY = 5;
  const queue = [...files];
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      while (queue.length) {
        const item = queue.pop();
        if (!item) return;
        const originalBytes = fs.readFileSync(item.localPath);
        // Gallery photos and other non-main car images are downscaled on the
        // way up (fit, no crop); main car photos and the hero keep full quality.
        let bytes = originalBytes;
        let contentType = 'image/jpeg';
        const ext = path.extname(item.localPath).toLowerCase();
        if (ext === '.png') contentType = 'image/png';
        if (ext === '.webp') contentType = 'image/webp';
        if (item.bucket === 'cars' && !mainCarRefs.has(item.ref)) {
          const out = await resizeToWidth(originalBytes, GALLERY_WIDTH);
          if (out) {
            bytes = out.buffer;
            contentType = out.mimetype;
          }
        }
        const name = path.basename(item.localPath);
        const { error } = await client.storage
          .from(item.bucket)
          .upload(name, bytes, { contentType, upsert: true });
        if (error) {
          console.warn(`[seed] upload failed for ${item.localPath}: ${error.message}`);
        } else {
          map.set(item.ref, `${SUPABASE_URL.replace(/\/$/, '')}/storage/v1/object/public/${item.bucket}/${name}`);
        }
        done += 1;
        if (done % 5 === 0 || done === files.length) console.log(`[seed] ${done}/${files.length} uploaded`);
      }
    })
  );
  return map;
}

/** Rewrites image references in car/settings blobs to their uploaded URLs. */
function rewriteValue(raw: string, map: Map<string, string>): string {
  if (!map.size || !raw.includes('/images/')) return raw;
  try {
    const parsed = JSON.parse(raw);
    let changed = false;
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.image === 'string' && map.has(parsed.image)) {
        parsed.image = map.get(parsed.image);
        changed = true;
      }
      if (Array.isArray(parsed.gallery)) {
        parsed.gallery = parsed.gallery.map((p: string) => (map.has(p) ? map.get(p) : p));
        changed = true;
      }
      if (typeof parsed.heroImage === 'string' && map.has(parsed.heroImage)) {
        parsed.heroImage = map.get(parsed.heroImage);
        changed = true;
      }
    }
    return changed ? JSON.stringify(parsed) : raw;
  } catch {
    return raw;
  }
}

function buildSql(rowsByTable: Map<string, Row[]>, imageMap: Map<string, string>): string {
  const lines: string[] = [];
  lines.push('-- Generated by scripts/seed-supabase.ts — safe to re-run.');
  lines.push('BEGIN;');
  lines.push('');
  lines.push('-- Schema (identical to what the app creates on first use).');
  lines.push(engineSql('postgres', CORE_DDL));
  lines.push(engineSql('postgres', CHARGING_DDL));
  lines.push('');

  const tables = TABLE_ORDER.filter((t) => rowsByTable.has(t));
  if (tables.length) {
    lines.push(`TRUNCATE ${tables.join(', ')} RESTART IDENTITY CASCADE;`);
    lines.push('');
  }

  for (const table of tables) {
    const rows = rowsByTable.get(table)!;
    if (!rows.length) continue;
    const cols = Object.keys(rows[0]);
    lines.push(`-- ${table}: ${rows.length} row(s)`);
    let idx = 0;
    for (const row of rows) {
      const values = cols.map((c) => {
        let v = row[c];
        // Text/JSON columns can carry image references that need rewriting.
        if (typeof v === 'string' && (table === 'cars' || table === 'settings')) {
          v = rewriteValue(v, imageMap);
        }
        return literal(v, idx++);
      });
      lines.push(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${values.join(', ')});`);
    }
    // Keep identity sequences above the highest imported id so future inserts
    // (charging sync, admin additions) never collide.
    if (cols.includes('id') && rows.length) {
      lines.push(
        `SELECT setval(pg_get_serial_sequence('${table}', 'id'), COALESCE((SELECT MAX(id) FROM ${table}), 1), true);`
      );
    }
    lines.push('');
  }

  lines.push('COMMIT;');
  return lines.join('\n');
}

async function applySql(sql: string): Promise<void> {
  if (!PG_URL) {
    console.error('[seed] --apply requires SUPABASE_DB_URL (preferred) or DATABASE_URL.');
    process.exit(1);
  }
  const client = new pg.Client({ connectionString: PG_URL, ...pgSslFor(PG_URL) });
  console.log('[seed] applying to Postgres...');
  await client.connect();
  try {
    // Simple query protocol runs the multi-statement script as one transaction.
    await client.query(sql);
    console.log('[seed] applied successfully.');
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const readDb = openReadableDb();

  // Main car photos keep their full quality during upload; every other car
  // image (gallery) is downscaled to GALLERY_WIDTH by the resize rule below.
  const mainCarRefs = new Set<string>();
  const carRows = readDb.prepare('SELECT data FROM cars').all() as Array<{ data: unknown }>;
  for (const row of carRows) {
    if (typeof row.data !== 'string') continue;
    try {
      const car = JSON.parse(row.data);
      if (typeof car.image === 'string' && car.image.startsWith('/images/cars/')) {
        mainCarRefs.add(car.image);
      }
    } catch {
      /* skip unparseable rows */
    }
  }

  const imageMap = doUploads ? await uploadImages(mainCarRefs) : new Map<string, string>();
  if (doUploads && imageMap.size) {
    console.log(`[seed] ${imageMap.size} image reference(s) will be rewritten.`);
  }

  const rowsByTable = new Map<string, Row[]>();
  for (const table of TABLE_ORDER) {
    const cols = readDb
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((c) => (c as { name: string }).name);
    if (!cols.length) continue; // table absent in this database
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = readDb.prepare(`SELECT * FROM ${table}`).all() as Row[];
    rowsByTable.set(table, rows);
    console.log(`[seed] ${table}: ${rows.length} row(s)`);
  }
  readDb.close();

  const sql = buildSql(rowsByTable, imageMap);
  fs.writeFileSync(OUTPUT, sql, 'utf8');
  console.log(`\n[seed] wrote ${OUTPUT}`);

  if (doApply) {
    await applySql(sql);
  } else {
    console.log('\nNext steps:');
    if (PG_URL) {
      console.log(`  npx tsx scripts/seed-supabase.ts --apply`);
    }
    console.log('  Or paste supabase-seed.sql into the Supabase SQL editor.');
    if (!doUploads || imageMap.size === 0) {
      console.log('\nTip: re-run with --upload-images to move local photos to');
      console.log('Supabase Storage and rewrite the image URLs in the seed.');
    }
  }
}

main().catch((err) => {
  console.error('[seed] failed:', err);
  process.exit(1);
});