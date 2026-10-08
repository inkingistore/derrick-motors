import path from 'path';
import { createDriver, engineSql, type SqlDriver } from './driver';
import { CORE_DDL } from './schema';
import { DATA_DIR } from '../lib/paths';

// Defaults inside DATA_DIR so a mounted volume carries the database too.
export const DB_PATH: string = process.env.DB_PATH || path.join(DATA_DIR, 'db.sqlite');

/**
 * The single database handle used by every repository.
 *
 * - No `DATABASE_URL`  -> SQLite (local dev, tests with `:memory:`).
 * - `DATABASE_URL` set -> Supabase PostgreSQL (production on Vercel).
 *
 * Both are async; schema creation is queued as an init task so the first query
 * on a cold start always sees a fully created database.
 */
export const sql: SqlDriver = createDriver({ sqliteFile: DB_PATH });
sql.addInit(() => sql.exec(engineSql(sql.engine, CORE_DDL)));

/** Backwards-compatible alias: the old code used `db.prepare(...)`. */
export const db = sql;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function rowToObj<T = Record<string, unknown>>(row: { id: number; data: string } | null | undefined): (T & { id: number }) | null {
  return row ? { ...JSON.parse(row.data), id: row.id } : null;
}
