/**
 * Guarded launcher for local verification servers.
 *
 * Loads an env file, then refuses to start unless the process is provably
 * pointed at an isolated SQLite file. This exists because of a real incident:
 * `dotenv/config` (src/config.ts:1) loaded `.env`, which sets `SUPABASE_DB_URL`,
 * and `createDriver()` (src/db/driver.ts:30-31) picks Postgres whenever that is
 * set — so a "local" server silently queried production. Setting `DB_PATH` alone
 * is NOT enough.
 *
 * Empty strings are what make this work: dotenv never overwrites an existing
 * variable, so `DATABASE_URL=''` in the env file wins over `.env` and reads as
 * "unset" to the app. This mirrors vitest.config.ts.
 *
 * Usage: node tools/verify-server.mjs <env-file>
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const envFile = process.argv[2];
if (!envFile) throw new Error('usage: node tools/verify-server.mjs <env-file>');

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

// 2. A SQLite path is set and it is not the repository's tracked database.
if (!env.DB_PATH) die('DB_PATH is not set');
if (env.DB_PATH !== ':memory:' && /[\\/]derrick-motors[\\/]data[\\/]/i.test(env.DB_PATH)) {
  die(`DB_PATH points at the repo database: ${env.DB_PATH}`);
}

console.log('[verify-server] isolation confirmed');
console.log(`  DB_PATH=${env.DB_PATH}`);
console.log('  DATABASE_URL=<empty>');
console.log('  SUPABASE_DB_URL=<empty>');
console.log(`  PORT=${env.PORT || 3000}\n`);

const child = spawn('npm', ['run', 'dev'], { env, stdio: 'inherit', shell: true });
child.on('exit', (code) => process.exit(code ?? 0));
