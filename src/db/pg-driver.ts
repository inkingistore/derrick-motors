import pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  BaseDriver,
  assertIdentifier,
  normalizeParams,
  toPgPlaceholders,
  type Engine,
  type RunResult,
  type SqlParam,
} from './base';

const { Pool } = pg;

/**
 * PostgreSQL driver for Supabase.
 *
 * - Queries are issued through a pool; inside `tx()` they are pinned to a
 *   single connection via AsyncLocalStorage, so nested repository calls join
 *   the same transaction instead of running outside it.
 * - `?` placeholders are rewritten to `$1..$n` (text literals are respected).
 * - `insert()` appends `RETURNING id`, which is how new row ids come back
 *   without a second SELECT.
 * - Connection is lazy: importing the module never opens a socket, which keeps
 *   local development (SQLite) and tests free of any Postgres dependency.
 */
export function pgSslFor(url: string): { ssl: { rejectUnauthorized: false } } | Record<string, never> {
  try {
    if (new URL(url).hostname.endsWith('.supabase.co')) {
      return { ssl: { rejectUnauthorized: false } };
    }
  } catch {
    /* unparseable connection string: let pg report the error */
  }
  return {};
}

export class PgDriver extends BaseDriver {
  readonly engine: Engine = 'postgres';
  readonly nowExpr = "to_char(now(), 'YYYY-MM-DD HH24:MI:SS')";

  private pool: pg.Pool | null = null;
  private readonly url: string;
  private readonly scope = new AsyncLocalStorage<pg.PoolClient>();

  constructor(url: string) {
    super();
    this.url = url;
    this.addInit(async () => {
      this.pool = new Pool({
        connectionString: this.url,
        max: 5,
        ...pgSslFor(this.url),
      });
      // Fail fast and loudly on boot rather than on the first user request.
      await this.pool.query('SELECT 1');
    });
  }

  private async query(sql: string, params?: SqlParam[]): Promise<pg.QueryResult> {
    await this.ready();
    const bound = toPgPlaceholders(sql);
    const values = normalizeParams(params);
    const client = this.scope.getStore();
    if (client) return client.query(bound, values);
    return (this.pool as pg.Pool).query(bound, values);
  }

  async all<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]> {
    const result = await this.query(sql, params);
    return result.rows as T[];
  }

  async get<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T | undefined> {
    const result = await this.query(sql, params);
    return result.rows[0] as T | undefined;
  }

  async run(sql: string, params?: SqlParam[]): Promise<RunResult> {
    const result = await this.query(sql, params);
    return { changes: result.rowCount ?? 0, lastInsertRowid: this.firstId(result.rows) };
  }

  async insert(sql: string, params?: SqlParam[]): Promise<number> {
    const withId = /\breturning\b/i.test(sql) ? sql : `${sql.trimEnd()} RETURNING id`;
    const result = await this.query(withId, params);
    return this.firstId(result.rows);
  }

  private firstId(rows: unknown[]): number {
    const row = rows[0] as { id?: unknown } | undefined;
    const id = row?.id;
    if (id === undefined || id === null) return 0;
    return Number(id);
  }

  async exec(sql: string): Promise<void> {
    await this.ready();
    const client = this.scope.getStore();
    if (client) {
      await client.query(sql);
      return;
    }
    await (this.pool as pg.Pool).query(sql);
  }

  async columns(table: string): Promise<string[]> {
    const result = await this.all<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1`,
      [assertIdentifier(table)]
    );
    return result.map((row) => row.column_name);
  }

  async tx<T>(fn: () => Promise<T>): Promise<T> {
    await this.ready();
    const pool = this.pool as pg.Pool;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.scope.run(client, fn);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* connection already aborted */
      }
      throw err;
    } finally {
      client.release();
    }
  }
}
