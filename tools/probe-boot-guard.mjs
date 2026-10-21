/**
 * End-to-end proof that a bare local start cannot reach production.
 *
 * Launches the built server (dist/index.js) twice:
 *   1. With the checkout's real .env in play (which sets SUPABASE_DB_URL and
 *      NODE_ENV=production) and no explicit engine -> MUST exit non-zero fast.
 *   2. With an explicit DB_ENGINE=sqlite and an isolated DB_PATH -> MUST start.
 *
 * The .env is loaded by the app itself via `dotenv/config`, so the first launch
 * is the genuine article, not a simulation.
 *
 * Run: node tools/probe-boot-guard.mjs
 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const results = [];
const check = (label, ok) => results.push({ label, ok });

function run(env, waitMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['dist/index.js'], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill();
      resolve({ code, out, err });
    };
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (err += d.toString()));
    child.on('exit', (code) => finish(code));
    const timer = setTimeout(() => finish(null), waitMs);
  });
}

// 1. The incident shape. `.env` is present in the working directory and is
//    loaded by the app; DATABASE_URL/SUPABASE_DB_URL are NOT pre-blanked here,
//    and the engine is not chosen explicitly.
const unaided = await run(
  {
    PORT: '3999',
    // Deliberately do NOT set DB_ENGINE, DATABASE_URL or SUPABASE_DB_URL.
    DATABASE_URL: undefined,
    SUPABASE_DB_URL: undefined,
    DB_PATH: join(tmpdir(), 'probe-boot-guard.sqlite'),
  },
  8000
);

// The app must have refused. Reaching the listen banner is a failure.
const reachedListen = /Server running on/.test(unaided.out);
check('bare local start does NOT reach production/listen', !reachedListen);
check('bare local start exits non-zero', unaided.code !== 0 && unaided.code !== null);
check(
  'the refusal explains the database choice',
  /Refusing to start|DB_ENGINE/.test(unaided.err + unaided.out)
);
check(
  'the refusal never prints a connection string',
  !/postgres:\/\//.test(unaided.err + unaided.out)
);

// 2. The guarded isolated start. Explicit SQLite, isolated file.
const guarded = await run(
  {
    PORT: '3998',
    DB_ENGINE: 'sqlite',
    DATABASE_URL: '',
    SUPABASE_DB_URL: '',
    DB_PATH: join(tmpdir(), 'probe-boot-guard-isolated.sqlite'),
    SKIP_MIGRATION: '1',
  },
  8000
);
const started = /Server running on|Environment:/.test(guarded.out);
check('explicitly isolated start succeeds', started);

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.label}`);
console.log(`\n${results.length - failed.length}/${results.length} assertions passed`);
if (failed.length) {
  console.log('\n--- unaided stdout ---\n' + unaided.out);
  console.log('--- unaided stderr ---\n' + unaided.err);
}
process.exit(failed.length ? 1 : 0);
