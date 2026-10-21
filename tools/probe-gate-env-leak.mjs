/**
 * Proves the gate refuses the checkout's .env database URL, even if it were
 * loaded into DATABASE_URL.
 *
 * The gate never reads .env. This test goes further: it assumes the worst — that
 * SUPABASE_DB_URL somehow reached DATABASE_URL — and shows the allowlist still
 * refuses it. That is the property that makes "cannot accidentally select the
 * production URL from .env" true by construction rather than by luck of naming.
 *
 * Run: node tools/probe-gate-env-leak.mjs
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const GATE = join(process.cwd(), 'tools', 'crm-postgres-gate.mjs');
const results = [];
const check = (label, ok, note = '') => results.push({ label, ok, note });

// The production host recorded in the incident evidence
// (docs/INCIDENT-PRODUCTION-CONTACT.md, "SUPABASE_DB_URL host=aws-0-eu-west-1.pooler.supabase.com").
// The password is a placeholder; nothing here connects.
const incidentUrl = 'postgres://operator:placeholder@aws-0-eu-west-1.pooler.supabase.com:6543/postgres';

function run(env) {
  const r = spawnSync(process.execPath, [GATE], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 15_000 });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

// 1. The exact worst case: the .env value arrived in DATABASE_URL.
{
  const r = run({ DATABASE_URL: incidentUrl });
  check('refuses the incident host if it reached DATABASE_URL', r.code !== 0 && /refusing to run the gate/.test(r.out));
  check('never prints the placeholder password', !r.out.includes('placeholder'));
  check('explains it is not disposable', /not loopback|Supabase/i.test(r.out));
}

// 2. A user who tries to allowlist the production host still cannot pass.
{
  const r = run({ DATABASE_URL: incidentUrl, CRM_GATE_ALLOW_HOST: 'aws-0-eu-west-1.pooler.supabase.com' });
  check('refuses even with the production host in CRM_GATE_ALLOW_HOST', r.code !== 0 && /refusing to run the gate/.test(r.out));
}

// 3. The gate ignores SUPABASE_DB_URL entirely — it only reads DATABASE_URL.
{
  const r = run({ SUPABASE_DB_URL: incidentUrl, DATABASE_URL: '' });
  check('ignores SUPABASE_DB_URL (asks for DATABASE_URL instead)', /DATABASE_URL must be set/.test(r.out));
}

// 4. With no DATABASE_URL at all, it refuses rather than guessing.
{
  const env = { ...process.env };
  delete env.DATABASE_URL;
  delete env.SUPABASE_DB_URL;
  const r = spawnSync(process.execPath, [GATE], { env, encoding: 'utf8', timeout: 15_000 });
  check('refuses when DATABASE_URL is absent', r.status !== 0 && /DATABASE_URL must be set/.test((r.stdout || '') + (r.stderr || '')));
}

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.label}${r.note ? `  ${r.note}` : ''}`);
console.log(`\n${results.length - failed.length}/${results.length} assertions passed`);
process.exit(failed.length ? 1 : 0);
