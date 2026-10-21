/**
 * Offline proof of the PostgreSQL gate's allowlist rule.
 *
 * Runs the gate with various targets and checks it refuses everything that is
 * not provably disposable — without needing a server, because a refused target
 * never reaches the connection step.
 *
 * Run: node tools/probe-gate-guard.mjs
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const GATE = join(process.cwd(), 'tools', 'crm-postgres-gate.mjs');
const results = [];
const check = (label, ok, note = '') => results.push({ label, ok, note });

function run(databaseUrl, allowHost) {
  const env = { ...process.env, DATABASE_URL: databaseUrl };
  if (allowHost === undefined) delete env.CRM_GATE_ALLOW_HOST;
  else env.CRM_GATE_ALLOW_HOST = allowHost;
  // A refused target exits by throwing; a permitted one would try to connect.
  // We only assert on refusals here, so a short timeout is fine.
  const r = spawnSync(process.execPath, [GATE], { env, encoding: 'utf8', timeout: 15_000 });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

const refused = (url, allowHost) => {
  const r = run(url, allowHost);
  return r.code !== 0 && /refusing to run the gate/.test(r.out);
};

// 1. The incident shape: the production Supabase pooler URL.
check(
  'refuses the production Supabase pooler URL',
  refused('postgres://u:secret@aws-0-eu-west-1.pooler.supabase.com:6543/postgres')
);
check('refuses a direct Supabase db host', refused('postgres://u:secret@db.abcdefg.supabase.co:5432/postgres'));

// 2. Even if someone allowlists a Supabase host, it is still refused.
check(
  'refuses Supabase even when named in CRM_GATE_ALLOW_HOST',
  refused('postgres://u:secret@aws-0-eu-west-1.pooler.supabase.com:6543/postgres', 'aws-0-eu-west-1.pooler.supabase.com')
);

// 3. An unrelated remote host (a blacklist would miss this).
check('refuses an unknown remote host', refused('postgres://u:secret@db.internal.example.com:5432/x'));

// 4. A remote host is allowed only when explicitly named.
check(
  'refuses a remote host when CRM_GATE_ALLOW_HOST names a DIFFERENT host',
  refused('postgres://u:secret@pg-test.example.com:5432/x', 'something-else.example.com')
);

// 5. Unparseable and credential-less inputs.
check('refuses an unparseable string', refused('not a connection string'));
check('refuses an empty DATABASE_URL', (() => {
  const r = run('');
  return r.code !== 0 && /DATABASE_URL must be set/.test(r.out);
})());

// 6. Loopback IS accepted (it proceeds past the guard, then fails to connect
//    because nothing is listening — that is a different failure).
{
  const r = run('postgres://postgres:postgres@127.0.0.1:59999/crm_gate');
  check(
    'loopback passes the allowlist (fails later at connection, not at the guard)',
    !/refusing to run the gate/.test(r.out) && /gate target \(redacted\)/.test(r.out),
    r.out.split('\n').find((l) => l.includes('gate target')) || ''
  );
}

// 7. An explicitly allowlisted host is accepted.
{
  const r = run('postgres://postgres:postgres@pg-gate.example.com:5432/crm_gate', 'pg-gate.example.com');
  check(
    'an explicitly named host passes the allowlist',
    !/refusing to run the gate/.test(r.out) && /CRM_GATE_ALLOW_HOST/.test(r.out)
  );
}

// 8. Redaction: the password must never appear in output.
{
  const r = run('postgres://user:SUPERSECRET@db.internal.example.com:5432/crm_gate');
  check('the password never appears in output', !r.out.includes('SUPERSECRET'));
  check('output names the host only (redacted form)', r.out.includes('db.internal.example.com:5432/crm_gate'));
}

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.label}${r.note ? `  ${r.note}` : ''}`);
console.log(`\n${results.length - failed.length}/${results.length} assertions passed`);
process.exit(failed.length ? 1 : 0);
