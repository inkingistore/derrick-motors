/**
 * Proves the Phase 1 guard against the checkout's real .env shape.
 *
 * Before the fix: a bare `npm run dev` with .env's SUPABASE_DB_URL selected
 * Postgres -> production. After the fix: the same environment must throw.
 *
 * Run: node tools/probe-db-guard.mjs
 */
import { resolveDatabaseTarget, isProductionHost } from '../dist/db/target.js';

const results = [];
const check = (label, ok) => results.push({ label, ok });

// 1. The exact incident shape: the checkout's .env has SUPABASE_DB_URL and
//    NODE_ENV=production. This MUST throw now.
const incidentShape = {
  SUPABASE_DB_URL: 'postgres://operator:secret@aws-0-eu-west-1.pooler.supabase.com:6543/postgres',
  NODE_ENV: 'production',
  DB_PATH: 'data/db.sqlite',
};
let threw = false;
let message = '';
try {
  resolveDatabaseTarget(incidentShape);
} catch (err) {
  threw = true;
  message = err.message;
}
check('incident shape refuses to start', threw);
check('refusal names the variable', /SUPABASE_DB_URL is set/.test(message));
check('refusal does not leak the password', !message.includes('secret') && !message.includes('postgres://'));
check('refusal names the host only', message.includes('aws-0-eu-west-1.pooler.supabase.com'));
check('refusal is actionable (names DB_ENGINE)', /DB_ENGINE=postgres/.test(message));

// 2. A plain local start with no URL still works, unchanged.
const plain = resolveDatabaseTarget({ DB_PATH: 'data/db.sqlite' });
check('plain local start stays SQLite', plain.engine === 'sqlite' && plain.url === null);

// 3. A deliberate Postgres opt-in works (the legitimate Postgres-gate path).
const deliberate = resolveDatabaseTarget({
  DB_ENGINE: 'postgres',
  DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/crm_gate',
});
check('deliberate Postgres opt-in resolves', deliberate.engine === 'postgres' && deliberate.url !== null);

// 4. Production on Vercel still resolves Postgres (deployment unaffected).
const vercel = resolveDatabaseTarget({
  VERCEL: '1',
  SUPABASE_DB_URL: 'postgres://u:p@aws-0-eu-west-1.pooler.supabase.com:6543/postgres',
});
check('Vercel deployment resolves Postgres', vercel.engine === 'postgres');

// 5. Host classification.
check('supabase.co is production', isProductionHost('postgres://u:p@db.x.supabase.co:5432/postgres'));
check('pooler.supabase.com is production', isProductionHost('postgres://u:p@aws-0-eu-west-1.pooler.supabase.com:6543/postgres'));
check('127.0.0.1 is local', !isProductionHost('postgres://u:p@127.0.0.1:5432/x'));
check('unparseable is production (safe direction)', isProductionHost('garbage'));

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.label}`);
console.log(`\n${results.length - failed.length}/${results.length} assertions passed`);
process.exit(failed.length ? 1 : 0);
