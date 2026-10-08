import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {
  BaseDriver,
  assertIdentifier,
  normalizeParams,
  type Engine,
  type RunResult,
  type SqlParam,
} from './base';

/**
 * SQLite driver (local development and the test suite).
 *
 * `node:sqlite` is synchronous, so every async method resolves immediately in
 * practice. Transactions are serialised through a promise queue: once a
 * `tx()` body awaits, another request could otherwise interleave queries
 * between BEGIN and COMMIT on the shared connection.
 */
export class SqliteDriver extends BaseDriver {
  readonly engine: Engine = 'sqlite';
  readonly nowExpr = "datetime('now')";

  private db: DatabaseSync;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(file: string) {
    super();
    let dbFile = file;
    if (file !== ':memory:') {
      const dir = path.dirname(file);
      try {
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      } catch {
        // Fallback to temp dir on read-only filesystems (e.g. Vercel serverless)
        const tmpDir = path.join('/tmp', 'derrick-motors', 'data');
        try {
          if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
        } catch {
          // ignore
        }
        dbFile = path.join(tmpDir, path.basename(file));
      }
    }
    this.db = new DatabaseSync(dbFile);
    this.addInit(async () => {
      this.db.exec('PRAGMA journal_mode = WAL');
      this.db.exec('PRAGMA busy_timeout = 5000');
      this.db.exec('PRAGMA foreign_keys = ON');
    });
  }

  private params(params?: SqlParam[]): Array<string | number | null> {
    return normalizeParams(params);
  }

  async all<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]> {
    await this.ready();
    return this.db.prepare(sql).all(...this.params(params)) as unknown as T[];
  }

  async get<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T | undefined> {
    await this.ready();
    return this.db.prepare(sql).get(...this.params(params)) as unknown as T | undefined;
  }

  async run(sql: string, params?: SqlParam[]): Promise<RunResult> {
    await this.ready();
    const r = this.db.prepare(sql).run(...this.params(params));
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }

  async insert(sql: string, params?: SqlParam[]): Promise<number> {
    const result = await this.run(sql, params);
    return result.lastInsertRowid;
  }

  async exec(sql: string): Promise<void> {
    await this.ready();
    this.db.exec(sql);
  }

  async columns(table: string): Promise<string[]> {
    await this.ready();
    const rows = this.db
      .prepare(`PRAGMA table_info(${assertIdentifier(table)})`)
      .all() as unknown as Array<{ name: string }>;
    return rows.map((row) => row.name);
  }

  tx<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(
      () => this.runTx(fn),
      () => this.runTx(fn)
    );
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async runTx<T>(fn: () => Promise<T>): Promise<T> {
    await this.ready();
    this.db.exec('BEGIN');
    try {
      const result = await fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* connection already rolled back */
      }
      throw err;
    }
  }
}
