import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { pgSslFor } from '../db/pg-driver';
import { resolveDatabaseTarget } from '../db/target';
import { DATA_DIR } from './paths';

/**
 * File-backed session store.
 *
 * Used only for local development. JSON files on disk cannot survive a
 * serverless cold start and are invisible to other instances, so production
 * uses `createSessionStore()` below with the Postgres store instead.
 */
export class FileStore extends session.Store {
  private dir: string;

  constructor(dir: string) {
    super();
    this.dir = dir;
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  private _file(sid: string): string {
    return path.join(this.dir, sid + '.json');
  }

  get(sid: string, cb: (err: unknown, session?: session.SessionData | null) => void): void {
    fs.readFile(this._file(sid), 'utf8', (err, data) => {
      if (err) return cb(null, null);
      try {
        cb(null, JSON.parse(data) as session.SessionData);
      } catch {
        cb(null, null);
      }
    });
  }

  set(sid: string, sess: session.SessionData, cb?: (err?: unknown) => void): void {
    fs.writeFile(this._file(sid), JSON.stringify(sess), (err) => {
      if (cb) cb(err);
    });
  }

  destroy(sid: string, cb?: (err?: unknown) => void): void {
    fs.unlink(this._file(sid), () => {
      if (cb) cb(null);
    });
  }

  touch(sid: string, sess: session.SessionData, cb?: (err?: unknown) => void): void {
    this.set(sid, sess, cb);
  }
}

let sessionPool: pg.Pool | null = null;

function pgSessionPool(url: string): pg.Pool {
  if (sessionPool) return sessionPool;
  sessionPool = new pg.Pool({
    connectionString: url,
    max: 3,
    ...pgSslFor(url),
  });
  return sessionPool;
}

/**
 * Picks the right session store for the runtime.
 *
 * - The resolved target is Postgres -> connect-pg-simple on the same database.
 *   Sessions survive cold starts, are shared across instances, and the table is
 *   created automatically.
 * - otherwise -> FileStore (local development, unchanged).
 *
 * The engine comes from `resolveDatabaseTarget()`, so sessions obey exactly the
 * same rule as the main driver: a local `.env` with a database URL but no
 * explicit `DB_ENGINE` throws here too, instead of quietly writing admin session
 * rows into production.
 */
export function createSessionStore(dir: string): session.Store {
  const target = resolveDatabaseTarget();
  if (target.engine === 'postgres') {
    const PgStore = connectPgSimple(session);
    return new PgStore({
      pool: pgSessionPool(target.url as string),
      tableName: 'sessions',
      createTableIfMissing: true,
      // Keep the table tidy without hammering Postgres on every write.
      pruneSessionInterval: 15 * 60,
    }) as session.Store;
  }
  if (process.env.NODE_ENV === 'production') {
    console.error(
      '[sessions] no Postgres target resolved in production; falling back to FileStore (ephemeral). ' +
        'Admin sessions will NOT survive cold starts/reloads. Set DATABASE_URL and DB_ENGINE=postgres to persist sessions.'
    );
  }
  return new FileStore(dir ?? path.join(DATA_DIR, 'sessions'));
}