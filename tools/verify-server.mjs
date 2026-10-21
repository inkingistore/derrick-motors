/**
 * Guarded launcher for local verification servers.
 *
 * Loads an env file, then refuses to start unless the process is provably
 * pointed at an isolated SQLite file. This exists because of a real incident:
 * `dotenv/config` (src/config.ts:1) loaded `.env`, which sets `SUPABASE_DB_URL`,
 * and `createDriver()` picked Postgres whenever that was set — so a "local"
 * server silently queried production. Setting `DB_PATH` alone is NOT enough.
 *
 * Empty strings are what make this work: dotenv never overwrites an existing
 * variable, so `DATABASE_URL=''` in the env file wins over `.env` and reads as
 * "unset" to the app. This mirrors vitest.config.ts.
 *
 * Since src/db/target.ts landed, `createDriver()` itself refuses a bare URL, so
 * this tool is now a second belt rather than the only one. It additionally
 * demands `DB_ENGINE=sqlite`, which makes the intent explicit in the env file
 * rather than relying on blanking.
 *
 * Usage: node tools/verify-server.mjs <env-file>
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const envFile = process.argv[2];
if (!envFile) throw new Error('usage: node tools/verify-server.mjs <env-file>');

/**
 * Local copy of the production-host rule from src/db/target.ts.
 *
 * Deliberately duplicated rather than imported: this tool must run even when
 * `dist/` is stale or missing, and a safety guard that can fail to load is
 * worse than no guard. The two definitions are kept in step by
 * src/tests/db-target.test.ts, which asserts the same cases.
 */
function isProductionHost(url) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return true;
  }
  if (!host) return true;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return false;
  return true;
}

const env = { ...process.env };
for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
  if (m) env[m[1]] = m[2].trim();
}

const die = (msg) => {
  console.error(`\n[verify-server] REFUSING TO START: ${msg}\n`);
  process.exit(1);
};

// 1. No Postgres selection is possible.
for (const key of ['DATABASE_URL', 'SUPABASE_DB_URL']) {
  if (env[key]) die(`${key} is set — this server would talk to Postgres, not SQLite`);
}

// 2. The engine is chosen explicitly. `DB_ENGINE=sqlite` is what a verification
//    env file must say; anything else (including unset) means the intent to use
//    SQLite is not stated, and this tool only starts servers it can vouch for.
if ((env.DB_ENGINE || '').trim().toLowerCase() !== 'sqlite') {
  die('DB_ENGINE=sqlite is not set — the isolated target is not explicitly requested');
}

// 3. A SQLite path is set and it is not the repository's tracked database.
if (!env.DB_PATH) die('DB_PATH is not set');
if (env.DB_PATH !== ':memory:' && /[\\/]derrick-motors[\\/]data[\\/]/i.test(env.DB_PATH)) {
  die(`DB_PATH points at the repo database: ${env.DB_PATH}`);
}

// 4. Nothing loaded may point at a production host, even as a leftover alias.
for (const key of ['DATABASE_URL', 'SUPABASE_DB_URL']) {
  if (env[key] && isProductionHost(env[key])) {
    die(`${key} resolves to a production host — refusing even though it should be blank`);
  }
}

console.log('[verify-server] isolation confirmed');
console.log(`  DB_PATH=${env.DB_PATH}`);
console.log('  DB_ENGINE=sqlite');
console.log('  DATABASE_URL=<empty>');
console.log('  SUPABASE_DB_URL=<empty>');
console.log(`  PORT=${env.PORT || 3000}\n`);

const child = spawn('npm', ['run', 'dev'], { env, stdio: 'inherit', shell: true });
child.on('exit', (code) => process.exit(code ?? 0));
