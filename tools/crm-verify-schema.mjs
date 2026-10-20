/**
 * Creates the CRM tables in an ISOLATED verification database only.
 *
 * The schema deliberately stays unregistered in application code — that is the
 * open PostgreSQL gate. This script exists so the CRM screens can be exercised in
 * a browser against real tables, without touching `data/db.sqlite` or anything
 * production, and without wiring `ensureCrmSchema()` into the app.
 *
 * Usage (from the project root):
 *   $env:DB_PATH='...\Temp\opencode\crm-verify.sqlite'; node tools/crm-verify-schema.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const dbPath = process.env.DB_PATH;
if (!dbPath) throw new Error('DB_PATH must be set');

// Guard: never let this run against the repository's tracked database.
if (/[\\/]derrick-motors[\\/]data[\\/]/i.test(dbPath)) {
  throw new Error(`refusing to create CRM tables in the repo database: ${dbPath}`);
}

const ddlSource = readFileSync('src/db/crm-ddl.ts', 'utf8');
const match = ddlSource.match(/export const CRM_DDL = `([\s\S]*?)`;/);
if (!match) throw new Error('CRM_DDL not found in src/db/crm-ddl.ts');

// `CRM_ADDITIONS` is the upgrade path a deployed database actually takes, so the
// verification DB must take it too — otherwise it would not exercise the same
// shape the app will see. Parsed rather than imported so this stays a plain
// script with no TS loader.
const additionsMatch = ddlSource.match(/export const CRM_ADDITIONS[^=]*=\s*\[([\s\S]*?)\];/);
if (!additionsMatch) throw new Error('CRM_ADDITIONS not found in src/db/crm-ddl.ts');

const additions = [...additionsMatch[1].matchAll(/\['([a-z_]+)',\s*'([a-z_]+)',\s*'([^']+)'\]/g)].map((m) => [
  m[1],
  m[2],
  m[3],
]);

const db = new DatabaseSync(dbPath);
db.exec(match[1]);

// Apply each additive column if the table lacks it — the same idempotent loop
// `ensureCrmSchema()` runs.
for (const [table, column, ddl] of additions) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name);
  if (cols.length && !cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    console.log(`applied CRM_ADDITIONS: ${table}.${column} ${ddl}`);
  }
}

const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
  .all()
  .map((r) => r.name);

console.log('CRM verification DB ready:', dbPath);
console.log('tables:', tables.join(', '));
db.close();
