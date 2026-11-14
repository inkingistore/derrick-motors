/**
 * Driver base: shared types, parameter normalization, placeholder rewriting
 * and the lazy-init base class.
 *
 * Kept free of any driver import so `driver.ts` (which imports both driver
 * implementations) never forms a runtime cycle with them.
 */

export type SqlParam = string | number | boolean | null | undefined;
export type Engine = 'sqlite' | 'postgres';

export interface RunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface SqlDriver {
  readonly engine: Engine;
  /** SQL expression yielding the current timestamp as `YYYY-MM-DD HH:MM:SS`. */
  readonly nowExpr: string;
  /** Queues work that must finish before the first query (connect, DDL). */
  addInit(task: () => Promise<void>): void;
  all<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T | undefined>;
  run(sql: string, params?: SqlParam[]): Promise<RunResult>;
  /** Executes an INSERT and returns the new row id. */
  insert(sql: string, params?: SqlParam[]): Promise<number>;
  exec(sql: string): Promise<void>;
  /** Column names of a table (whitelisted identifier). */
  columns(table: string): Promise<string[]>;
  /** Runs `fn` inside a transaction; nested repository calls join it. */
  tx<T>(fn: () => Promise<T>): Promise<T>;
  /** Serializes schema initialization across concurrent application instances. */
  withSchemaLock<T>(fn: () => Promise<T>): Promise<T>;
}

/** Booleans/undefined are not portable bind values; normalize once, here. */
export function normalizeParams(params: SqlParam[] = []): Array<string | number | null> {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p;
  });
}

/** Converts `?` placeholders to Postgres `$1..$n`, ignoring text literals. */
export function toPgPlaceholders(sql: string): string {
  let out = '';
  let inString = false;
  let index = 0;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (inString) {
      out += ch;
      if (ch === "'") {
        if (sql[i + 1] === "'") {
          out += "'";
          i++;
        } else {
          inString = false;
        }
      }
      continue;
    }
    if (ch === "'") {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '?') {
      out += `$${++index}`;
      continue;
    }
    out += ch;
  }
  return out;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
export function assertIdentifier(name: string): string {
  if (!IDENTIFIER.test(name)) throw new Error(`Unsafe SQL identifier: ${name}`);
  return name;
}

import { AsyncLocalStorage } from 'node:async_hooks';

/** True while an init task is executing. Queries issued *by* an init task must
 * run immediately (else the init chain deadlocks waiting on itself); queries
 * from anywhere else always wait for the whole chain to settle first. */
const initTaskScope = new AsyncLocalStorage<true>();

/** Shared lazy-init plumbing: queued tasks run before the first query. */
/** True for errors that mean the schema object already exists (concurrent cold start). */
export function isBenignSchemaError(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  const code = String(e?.code || '');
  if (['42P07', '42701', '42P06', '42710'].includes(code)) return true;
  const msg = String(e?.message || '').toLowerCase();
  return (
    msg.includes('already exists') ||
    msg.includes('duplicate column') ||
    msg.includes('duplicate table') ||
    msg.includes('duplicate object')
  );
}

export abstract class BaseDriver implements SqlDriver {
  abstract readonly engine: Engine;
  abstract readonly nowExpr: string;

  private init: Promise<void> = Promise.resolve();

  addInit(task: () => Promise<void>): void {
    this.init = this.init.then(() =>
      initTaskScope.run(true, async () => {
        try {
          await this.withSchemaLock(() => task());
        } catch (err) {
          if (isBenignSchemaError(err)) {
            console.warn('[db] benign schema race ignored:', (err as Error).message);
            return;
          }
          throw err;
        }
      })
    );
  }

  /**
   * Default: no cross-process lock. SQLite is a single process, so its DDL is
   * already serialized. PostgreSQL overrides this to serialize concurrent cold
   * starts (see `PgDriver.withSchemaLock`).
   */
  withSchemaLock<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  protected ready(): Promise<void> {
    if (initTaskScope.getStore()) return Promise.resolve();
    return this.init;
  }

  abstract all<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]>;
  abstract get<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T | undefined>;
  abstract run(sql: string, params?: SqlParam[]): Promise<RunResult>;
  abstract insert(sql: string, params?: SqlParam[]): Promise<number>;
  abstract exec(sql: string): Promise<void>;
  abstract columns(table: string): Promise<string[]>;
  abstract tx<T>(fn: () => Promise<T>): Promise<T>;
}