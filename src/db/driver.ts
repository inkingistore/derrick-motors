import { SqliteDriver } from './sqlite-driver';
import { PgDriver } from './pg-driver';
import type { Engine } from './base';

/**
 * Database driver selection.
 *
 * The application used to talk to `node:sqlite` directly through synchronous
 * calls. Vercel serverless functions have no persistent filesystem, so
 * production runs against Supabase (PostgreSQL) instead, while local
 * development and the test suite keep using SQLite (`:memory:` in tests).
 *
 * `DATABASE_URL` (or `SUPABASE_DB_URL`) selects Postgres; without it the app
 * falls back to SQLite — so local dev works with zero configuration.
 */

/**
 * Rewrites the SQLite-flavoured DDL used in this repo to Postgres. The schema
 * is written once (SQLite) and translated here so the two engines cannot drift.
 */
export function engineSql(engine: Engine, sql: string): string {
  if (engine === 'sqlite') return sql;
  return sql
    .replace(/INTEGER PRIMARY KEY AUTOINCREMENT/g, 'SERIAL PRIMARY KEY')
    .replace(/DEFAULT \(datetime\('now'\)\)/g, "DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')")
    .replace(/\bREAL\b/g, 'DOUBLE PRECISION');
}

export function createDriver(opts: { sqliteFile: string }): import('./base').SqlDriver {
  const url = (process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '').trim();
  return url ? new PgDriver(url) : new SqliteDriver(opts.sqliteFile);
}

export type { Engine, RunResult, SqlDriver, SqlParam } from './base';
export { BaseDriver, normalizeParams, toPgPlaceholders, assertIdentifier } from './base';