import { SqliteDriver } from './sqlite-driver';
import { PgDriver } from './pg-driver';
import { resolveDatabaseTarget } from './target';
import type { Engine } from './base';

/**
 * Database driver selection.
 *
 * The engine is decided entirely by `resolveDatabaseTarget()` (src/db/target.ts)
 * rather than by "a URL is present". That distinction is the fix for the
 * production-contact incident: a local `.env` setting `SUPABASE_DB_URL` no longer
 * silently selects Postgres, it raises a refusal unless the operator asked for
 * Postgres explicitly with `DB_ENGINE=postgres` (or the process is a real
 * deployment).
 *
 * `DATABASE_URL` (or `SUPABASE_DB_URL`) alone selects Postgres **only** in a
 * genuine deployment; locally it is a hazard. Without any URL the app still
 * falls back to SQLite, so local development needs zero configuration.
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
  const target = resolveDatabaseTarget();
  return target.engine === 'postgres' ? new PgDriver(target.url as string) : new SqliteDriver(opts.sqliteFile);
}

export type { Engine, RunResult, SqlDriver, SqlParam } from './base';
export { BaseDriver, normalizeParams, toPgPlaceholders, assertIdentifier } from './base';