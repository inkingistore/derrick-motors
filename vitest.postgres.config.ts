import { defineConfig } from 'vitest/config';
import { isProductionHost } from './src/db/target';

/**
 * PostgreSQL verification config (C1/C6).
 *
 * Run with `npm run test:postgres` and `TEST_DATABASE_URL` pointing at a
 * **disposable** PostgreSQL database. The default `vitest.config.ts` blanks
 * every database URL so `npm test` can never reach a server; this config is the
 * only one that connects, and it refuses anything that is not provably
 * disposable.
 *
 * A target is accepted only when BOTH hold:
 *   1. its host is loopback (`127.0.0.1`, `localhost`, `::1`), or the host is
 *      named exactly in `PG_GATE_ALLOW_HOST` (a throwaway container, say); and
 *   2. it does not look like Supabase.
 *
 * `TEST_DATABASE_URL` is read from the shell, never from `.env`: a checkout's
 * `.env` holds the production Supabase URL, so reading it here would be the
 * production-contact incident again. See `docs/POSTGRES-VERIFICATION.md`.
 */

const target = (process.env.TEST_DATABASE_URL || '').trim();

if (!target) {
  throw new Error(
    'TEST_DATABASE_URL is required for the PostgreSQL verification suite.\n' +
      'Point it at a DISPOSABLE database; see docs/POSTGRES-VERIFICATION.md.\n' +
      'Example: $env:TEST_DATABASE_URL=\'postgres://postgres@127.0.0.1:55432/derrick_gate\'; npm run test:postgres'
  );
}

let host = '';
try {
  host = new URL(target).hostname.toLowerCase();
} catch {
  throw new Error('TEST_DATABASE_URL is not a parseable connection URL.');
}
if (!host) throw new Error('TEST_DATABASE_URL has no host, so it cannot be proven disposable.');
if (host.includes('supabase')) {
  throw new Error(`refusing to run: TEST_DATABASE_URL points at Supabase (${host}). This is never disposable.`);
}
const allowHost = (process.env.PG_GATE_ALLOW_HOST || '').trim().toLowerCase();
if (isProductionHost(target) && host !== allowHost) {
  throw new Error(
    `refusing to run: TEST_DATABASE_URL host (${host}) is not loopback and is not named in PG_GATE_ALLOW_HOST.`
  );
}

export default defineConfig({
  test: {
    environment: 'node',
    env: {
      // The application's own target policy requires this explicit choice.
      DB_ENGINE: 'postgres',
      DATABASE_URL: target,
      // Never let a shell/.env alias select something else.
      SUPABASE_DB_URL: '',
      NODE_ENV: 'test',
      ADMIN_PASSWORD: 'testpass',
      SESSION_SECRET: 'testsecret',
      SKIP_MIGRATION: '1',
      // Hard isolation from real buckets and paid AI providers, exactly as the
      // default config does.
      SUPABASE_URL: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
      GEMINI_API_KEY: '',
      OPENAI_API_KEY: '',
    },
    fileParallelism: false,
    include: ['src/tests/postgres/**/*.pgtest.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
