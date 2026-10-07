import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import fs from 'fs';
import { DATA_DIR } from '../lib/paths';

function ensureDir(p: string): void {
  if (p === ':memory:') return;
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
}

// Defaults inside DATA_DIR so a mounted volume carries the database too.
const DB_PATH: string = process.env.DB_PATH || path.join(DATA_DIR, 'db.sqlite');
ensureDir(path.dirname(DB_PATH));

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA busy_timeout = 5000');
db.exec('PRAGMA foreign_keys = ON');
db.exec(`
  CREATE TABLE IF NOT EXISTS cars     (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS leads    (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function rowToObj<T = Record<string, unknown>>(row: { id: number; data: string } | null | undefined): (T & { id: number }) | null {
  return row ? { ...JSON.parse(row.data), id: row.id } : null;
}

export { DB_PATH };