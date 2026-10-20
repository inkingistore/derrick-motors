/**
 * Core schema (cars, leads, settings).
 *
 * Written in SQLite flavour and translated by `engineSql()` when the engine is
 * Postgres, so the two backends can never drift apart.
 *
 * `cars` and `leads` intentionally keep their payloads as JSON documents: the
 * application already treats them that way, and it makes the Supabase migration
 * a pure lift with no field-by-field transformation.
 */
export const CORE_DDL = `
  CREATE TABLE IF NOT EXISTS cars     (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS leads    (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS scrape_history (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS rate_limits (
    key TEXT PRIMARY KEY,
    count INTEGER NOT NULL DEFAULT 1,
    window_start TEXT NOT NULL
  );
`;
