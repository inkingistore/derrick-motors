/**
 * Database target policy — the single decision point for which engine the app
 * talks to, and the guard that stops a local process from silently reaching
 * production.
 *
 * ## Why this exists
 *
 * The production-contact incident (docs/INCIDENT-PRODUCTION-CONTACT.md) had one
 * root cause: *the presence of a database URL was the switch*. `.env` in a
 * developer checkout sets `SUPABASE_DB_URL`, so a plain `npm run dev` selected
 * the Postgres driver and connected to production. Nothing asked the operator to
 * choose; the choice was made for them, silently, by a variable that is loaded
 * automatically.
 *
 * `NODE_ENV` cannot be the switch either: the checkout's `.env` also declares
 * `NODE_ENV=production`, so a local machine already claims to be production.
 *
 * ## The rule
 *
 * Postgres is used **only** when the operator explicitly asks for it with
 * `DB_ENGINE=postgres`. A URL that is present *without* that explicit choice is
 * treated as a hazard, not a signal: the process refuses to start and says which
 * variable is set, without ever printing its value.
 *
 * Two deliberate exceptions keep existing deployments working:
 *  - `VERCEL` is set (a real Vercel deployment), or
 *  - `NODE_ENV=production` **and** `DATABASE_URL` (not the `SUPABASE_DB_URL`
 *    alias) is set — the documented production configuration.
 *
 * In both those cases the explicit ask is implicit in the *platform*, not in a
 * developer's local `.env`, which is the distinction the incident turned on.
 */

import type { Engine } from './base';

/** Explicit opt-in value for `DB_ENGINE`. */
export const POSTGRES_ENGINE = 'postgres';
export const SQLITE_ENGINE = 'sqlite';

export interface DatabaseTarget {
  engine: Engine;
  /** Connection string, only ever set for Postgres. Never logged. */
  url: string | null;
  /** How the decision was reached — useful in tests and diagnostics. */
  reason: string;
}

export interface TargetEnv {
  [key: string]: string | undefined;
}

/** A fast, dependency-free check for the hosts this project's production uses. */
export function isProductionHost(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    // An unparseable string is not provably safe, so treat it as production.
    return true;
  }
  if (!host) return true;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return false;
  if (host.endsWith('.supabase.co') || host.endsWith('.supabase.com')) return true;
  if (host.includes('pooler.supabase')) return true;
  // A remote host that is not obviously local is treated as production too:
  // this guard exists to be wrong in the safe direction.
  return true;
}

/**
 * Describes a URL without disclosing it: host only, credentials stripped.
 *
 * Error messages and logs must never carry a connection string — it contains
 * the database password. This is the only form a URL may take in output.
 */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}${u.port ? `:${u.port}` : ''}`;
  } catch {
    return '<unparseable connection string>';
  }
}

/** The URL variables, in the order the rest of the app reads them. */
function databaseUrl(env: TargetEnv): { name: string; value: string } | null {
  for (const name of ['DATABASE_URL', 'SUPABASE_DB_URL']) {
    const value = (env[name] ?? '').trim();
    if (value) return { name, value };
  }
  return null;
}

/**
 * Decides the engine, or throws when the environment is ambiguous in the way
 * that caused the incident.
 *
 * The thrown message names the variable and the redacted host, never the value,
 * and always says how to proceed — either set `DB_ENGINE=postgres` deliberately
 * or blank the variable for local work.
 */
export function resolveDatabaseTarget(env: TargetEnv = process.env): DatabaseTarget {
  const asked = (env.DB_ENGINE ?? '').trim().toLowerCase();
  const url = databaseUrl(env);

  if (asked && asked !== POSTGRES_ENGINE && asked !== SQLITE_ENGINE) {
    throw new Error(
      `DB_ENGINE="${asked}" is not understood. Use "sqlite" for a local file or "postgres" for a server database.`
    );
  }

  // 1. Explicit SQLite: the operator's choice wins outright, and a stray URL
  //    is then simply not used. This is the safe local default.
  if (asked === SQLITE_ENGINE) {
    return { engine: 'sqlite', url: null, reason: 'DB_ENGINE=sqlite' };
  }

  // 2. Explicit Postgres: allowed, but must actually have somewhere to go.
  if (asked === POSTGRES_ENGINE) {
    if (!url) {
      throw new Error('DB_ENGINE=postgres is set but neither DATABASE_URL nor SUPABASE_DB_URL provides a connection string.');
    }
    return { engine: 'postgres', url: url.value, reason: 'DB_ENGINE=postgres' };
  }

  // 3. No explicit choice. A database URL here is the incident's exact shape:
  //    refuse rather than connect. A deployment is recognised by its platform,
  //    not by a developer's local .env.
  if (url) {
    const onVercel = Boolean((env.VERCEL ?? '').trim());
    const productionConfigured =
      (env.NODE_ENV ?? '').trim() === 'production' && url.name === 'DATABASE_URL';

    if (onVercel || productionConfigured) {
      return {
        engine: 'postgres',
        url: url.value,
        reason: onVercel ? 'VERCEL is set' : 'NODE_ENV=production with DATABASE_URL',
      };
    }

    throw new Error(
      `Refusing to start: ${url.name} is set (host ${redactUrl(url.value)}) but no database was chosen explicitly. ` +
        'This is how a local process reaches production by accident (docs/INCIDENT-PRODUCTION-CONTACT.md). ' +
        `Set DB_ENGINE=postgres to use it deliberately, or blank ${url.name} to use the local SQLite file.`
    );
  }

  // 4. Nothing set: the local SQLite default, unchanged.
  return { engine: 'sqlite', url: null, reason: 'no database URL set' };
}
