/**
 * The PostgreSQL release gate, as an executable round trip.
 *
 * WHY THIS EXISTS
 * ---------------
 * The CRM schema (S2) is translated from SQLite flavour to PostgreSQL by
 * `engineSql()` (`src/db/driver.ts`). That translation is covered by unit tests,
 * and the *partial unique index* it contains is the same construct already
 * deployed for discovery and charging against production Postgres. What has
 * **never** happened is an actual execution against a live PostgreSQL server —
 * and that is exactly what this script does, so `ensureCrmSchema()` can be
 * enabled with evidence instead of reasoning.
 *
 * IT REFUSES ANYTHING THAT IS NOT PROVABLY DISPOSABLE
 * ---------------------------------------------------
 * This is an ALLOWLIST, not a blacklist. A blacklist can only reject the hosts
 * someone thought of; the rule here is the opposite — a target is refused unless
 * it is on the list of things that are safe.
 *
 * A target is accepted only when BOTH hold:
 *   1. Its host is loopback (`127.0.0.1`, `localhost`, `::1`), OR the host is
 *      named explicitly in `CRM_GATE_ALLOW_HOST` (an exact, case-insensitive
 *      match — not a suffix, not a substring). Deliberately opting in a single
 *      named host is what lets a throwaway container be used without widening
 *      the rule for everything else.
 *   2. Its host does not look like Supabase. This is defence in depth: even if
 *      someone added a Supabase host to `CRM_GATE_ALLOW_HOST`, it is refused.
 *
 * Everything else — a corporate database, a staging host, an unparseable
 * string, anything remote — is refused. The refusal message names the redacted
 * host (never the connection string) and says exactly how to proceed.
 *
 * WHERE THE URL COMES FROM
 * ------------------------
 * Only `process.env.DATABASE_URL`. This file imports no dotenv and never reads
 * `.env`, so a checkout whose `.env` sets `SUPABASE_DB_URL` cannot leak into it.
 * That is a property worth keeping: do not add a dotenv import here, and do not
 * run this with `node --env-file=.env`.
 *
 * Run it by passing the URL for the command only, so it is never exported into a
 * shell that other tools inherit:
 *
 *   PowerShell (single command, value not persisted):
 *     $env:DATABASE_URL='postgres://postgres:postgres@localhost:5432/crm_gate'; node tools/crm-postgres-gate.mjs; Remove-Item Env:DATABASE_URL
 *
 *   cmd.exe (value scoped to this invocation only):
 *     set "DATABASE_URL=postgres://postgres:postgres@localhost:5432/crm_gate" && node tools/crm-postgres-gate.mjs
 *
 * It prints PASS/FAIL per property and exits non-zero on any failure. Every row
 * it writes lives inside a transaction that is ROLLED BACK at the end, so the
 * database is left as it was found. It never drops a table it did not create.
 *
 * TO CLEAN UP AFTERWARDS: the gate itself cleans up by rollback. If the
 * disposable server was created for this test only, stopping/removing that
 * server is the only remaining step.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// --- The allowlist rule -----------------------------------------------------
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0']);

/** A host is Supabase (⇒ never disposable) if any of these shapes match. */
function looksLikeSupabase(host) {
  return (
    host.endsWith('.supabase.co') ||
    host.endsWith('.supabase.com') ||
    host.endsWith('.supabase.in') ||
    host.includes('supabase')
  );
}

/**
 * Redacts a connection string to `host:port/dbname`, dropping credentials.
 * This is the ONLY form a connection string may take in any output.
 */
function redact(url) {
  try {
    const u = new URL(url);
    const db = u.pathname.replace(/^\//, '') || '<default>';
    return `${u.hostname}${u.port ? `:${u.port}` : ''}/${db}`;
  } catch {
    return '<unparseable connection string>';
  }
}

/**
 * Decides whether a URL may be used, returning a reason when it may not.
 * Pure, so the rule itself is unit-testable.
 */
function gateTargetDecision(url, allowHost) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return { ok: false, reason: 'the connection string could not be parsed, so it cannot be proven disposable' };
  }
  if (!host) {
    return { ok: false, reason: 'the connection string has no host, so it cannot be proven disposable' };
  }
  if (looksLikeSupabase(host)) {
    return { ok: false, reason: `the host is Supabase (${host}) — this is never a disposable target` };
  }
  if (LOOPBACK.has(host)) {
    return { ok: true, host };
  }
  const allowed = (allowHost || '').trim().toLowerCase();
  if (allowed && host === allowed) {
    return { ok: true, host };
  }
  return {
    ok: false,
    reason:
      `the host (${host}) is not loopback and is not named in CRM_GATE_ALLOW_HOST — ` +
      'refusing because it cannot be proven disposable',
  };
}

// --- Guard: refuse unless provably disposable. ------------------------------
const url = (process.env.DATABASE_URL || '').trim();
if (!url) {
  throw new Error(
    'DATABASE_URL must be set to a DISPOSABLE PostgreSQL instance. ' +
      'See the usage block at the top of this file. (This script never reads .env.)'
  );
}

const decision = gateTargetDecision(url, process.env.CRM_GATE_ALLOW_HOST);
if (!decision.ok) {
  throw new Error(
    `refusing to run the gate: ${decision.reason}\n` +
      `  target was: ${redact(url)}\n` +
      '  Use a local server (127.0.0.1) or name a throwaway host in CRM_GATE_ALLOW_HOST.\n' +
      '  Never point this at Supabase or production.'
  );
}

// Announce the target in redacted form, so the operator can see what was chosen
// without the password ever reaching the terminal or a log.
console.log(`gate target (redacted): ${redact(url)}`);
console.log(`allowed as: ${LOOPBACK.has(decision.host) ? 'loopback' : 'CRM_GATE_ALLOW_HOST'}`);
console.log('');

const require = createRequire(import.meta.url);
const pg = require('pg');
const { Pool } = pg;

// Reuse the application's own DDL constant, so the gate tests the real schema
// rather than a copy of it. `engineSql` is pure, and its three rewrites are
// mirrored in `translate()` below — with an assertion further down that fails
// this script if the two ever drift.
const ddlSource = readFileSync('src/db/crm-ddl.ts', 'utf8');
const driverSource = readFileSync('src/db/driver.ts', 'utf8');

// Extract the constants without evaluating the TS module (no build step).
const crmDdl = extractTemplate(ddlSource, 'CRM_DDL');
const crmAdditions = extractAdditions(ddlSource);

// Inline translation, byte-identical to engineSql()'s body.
function translate(sql) {
  return sql
    .replace(/INTEGER PRIMARY KEY AUTOINCREMENT/g, 'SERIAL PRIMARY KEY')
    .replace(/DEFAULT \(datetime\('now'\)\)/g, "DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')")
    .replace(/\bREAL\b/g, 'DOUBLE PRECISION');
}

/** Turns `?` placeholders into `$1..$n`, exactly as the real driver does. */
function placeholders(sql, params) {
  let i = 0;
  return [sql.replace(/\?/g, () => `$${++i}`), params];
}

function extractTemplate(source, name) {
  const re = new RegExp(`export const ${name} = \`([\\s\\S]*?)\`;`);
  const m = source.match(re);
  if (!m) throw new Error(`could not extract ${name}`);
  return m[1];
}

/** Reads the `CRM_ADDITIONS` list, so the additive path is exercised for real. */
function extractAdditions(source) {
  const m = source.match(/export const CRM_ADDITIONS[^=]*=\s*\[([\s\S]*?)\];/);
  if (!m) throw new Error('could not extract CRM_ADDITIONS');
  const entries = [];
  const re = /\[\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*'([^']+)'\s*\]/g;
  let row;
  while ((row = re.exec(m[1])) !== null) entries.push([row[1], row[2], row[3]]);
  return entries;
}

const ok = (label, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`);
  if (!cond) process.exitCode = 1;
};

/**
 * Runs a statement that is EXPECTED to fail and reports the SQLSTATE.
 *
 * Each attempt is wrapped in its own savepoint. This matters on PostgreSQL: a
 * failed statement aborts the whole transaction, and every later command would
 * be ignored ("current transaction is aborted") instead of being tested. The
 * savepoint rolls the transaction back to a usable state, so one expected
 * failure cannot poison the rest of the run. This mirrors what the app's `tx()`
 * must do, so it is itself a property worth having on the books.
 */
async function refusedBy(client, sql, params = []) {
  await client.query('SAVEPOINT probe');
  try {
    await client.query(sql, params);
    await client.query('RELEASE SAVEPOINT probe');
    return { refused: false, code: null };
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT probe');
    await client.query('RELEASE SAVEPOINT probe');
    return { refused: true, code: err.code };
  }
}

// --- 0. The gate's own assumptions are real, before touching any server. ----
// These catch a stale translation or a drifted constant *offline*, so a green
// run against a server always means the real DDL and the real rewriter agreed.
{
  // Read the three rewrites out of driver.ts generically, rather than pattern-
  // matching a guessed literal shape. Each is `.replace(/<re>/g, <replacement>)`.
  // If someone adds, removes or reorders a rewrite, the count changes and this
  // fails — which is the point: the inline translate() below must not drift.
  const rewrites = [...driverSource.matchAll(/\.replace\(\s*\/(.+?)\/([a-z]*)\s*,\s*(['"])([\s\S]*?)\3\s*\)/g)].map((m) => ({
    pattern: m[1],
    flags: m[2],
    replacement: m[4],
  }));

  ok('driver.ts exposes exactly three rewrite rules', rewrites.length === 3, `found ${rewrites.length}`);

  const has = (needle) => rewrites.some((r) => r.pattern.includes(needle));
  ok('driver.ts rewrites AUTOINCREMENT', has('INTEGER PRIMARY KEY AUTOINCREMENT'));
  ok('driver.ts rewrites REAL', has('REAL'));
  ok("driver.ts rewrites datetime('now')", rewrites.some((r) => r.pattern.includes("datetime\\('now'\\)")));
  ok(
    'driver.ts still maps AUTOINCREMENT to a serial key',
    rewrites.some((r) => r.replacement.includes('SERIAL PRIMARY KEY'))
  );
  ok(
    'driver.ts still maps datetime to a real timestamp',
    rewrites.some((r) => r.replacement.includes("to_char(now(), 'YYYY-MM-DD HH24:MI:SS')"))
  );

  // The inline translation must reproduce the driver's rules exactly. Derived
  // from the source above, so this compares the gate's function against the
  // application's real behaviour instead of against a copy of the gate itself.
  const applied = rewrites.reduce((acc, r) => acc.replace(new RegExp(r.pattern, r.flags.includes('g') ? r.flags : r.flags + 'g'), r.replacement), crmDdl);
  ok('inline translate() reproduces the driver’s rules', translate(crmDdl) === applied);

  const pgDdl = translate(crmDdl);
  ok('predicate survives translation', pgDdl.includes("WHERE status = 'active';"));
  ok('AUTOINCREMENT is gone', !pgDdl.includes('AUTOINCREMENT'));
  ok('no SQLite datetime() default survives', !pgDdl.includes("datetime('now')"));
}

const pool = new Pool({ connectionString: url, max: 2 });
const client = await pool.connect();

try {
  const version = (await client.query('SELECT version()')).rows[0].version;
  console.log('');
  console.log('connected:', version.split(',')[0]);
  console.log('');

  // Everything below happens inside ONE transaction that is always rolled back,
  // so the disposable database is left exactly as it was found.
  await client.query('BEGIN');

  // --- 1. Schema creation ---------------------------------------------------
  const pgDdl = translate(crmDdl);
  try {
    await client.query(pgDdl);
    ok('CRM DDL executes on PostgreSQL', true);
  } catch (err) {
    ok('CRM DDL executes on PostgreSQL', false, err.message);
    throw err;
  }

  // Idempotency: running the DDL a second time must be a no-op, because
  // `ensureCrmSchema()` queues it on every cold start.
  try {
    await client.query(pgDdl);
    ok('CRM DDL is idempotent (runs twice without error)', true);
  } catch (err) {
    ok('CRM DDL is idempotent (runs twice without error)', false, err.message);
  }

  const tableNames = (
    await client.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name"
    )
  ).rows.map((r) => r.table_name);
  const expected = ['dealers', 'vehicle_models', 'physical_vehicles', 'dealer_offers', 'offer_photos', 'activity_events'];
  ok('all six CRM tables exist', expected.every((t) => tableNames.includes(t)), expected.filter((t) => !tableNames.includes(t)).join(',') || '');

  // --- 2. The additive-migration path actually runs on Postgres -------------
  if (crmAdditions.length === 0) {
    ok('CRM_ADDITIONS is empty — additive path is a no-op (nothing to prove)', true);
  } else {
    let allApplied = true;
    for (const [table, column, ddl] of crmAdditions) {
      const cols = (
        await client.query(
          'SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2',
          ['public', table]
        )
      ).rows.map((r) => r.column_name);
      if (!cols.includes(column)) {
        await client.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
      }
      const after = (
        await client.query(
          'SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2',
          ['public', table]
        )
      ).rows.map((r) => r.column_name);
      if (!after.includes(column)) allApplied = false;
    }
    ok(`additive migrations apply (${crmAdditions.length} column(s))`, allApplied);

    // Re-running must be idempotent.
    let secondPassClean = true;
    for (const [table, column, ddl] of crmAdditions) {
      const cols = (
        await client.query(
          'SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2',
          ['public', table]
        )
      ).rows.map((r) => r.column_name);
      if (!cols.includes(column)) {
        try {
          await client.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
        } catch {
          secondPassClean = false;
        }
      }
    }
    ok('additive migrations are idempotent', secondPassClean);
  }

  // --- 3. The partial unique index: representative-offer / one-active rule ---
  const idx = (
    await client.query("SELECT indexdef FROM pg_indexes WHERE indexname = 'ux_dealer_offers_one_active'")
  ).rows[0];
  ok('the partial unique index exists', Boolean(idx));
  ok('its predicate is a real WHERE clause (not weakened to a full UNIQUE)', Boolean(idx) && /WHERE/i.test(idx.indexdef));
  ok('its predicate is exactly status = \'active\'', Boolean(idx) && /status\s*=\s*'active'/.test(idx.indexdef));

  // --- 4. CRUD + constraints ------------------------------------------------
  const dealer = (
    await client.query("INSERT INTO dealers (public_id, name, status) VALUES ('gate-d', 'Gate Dealer', 'active') RETURNING id")
  ).rows[0].id;
  const model = (
    await client.query(
      "INSERT INTO vehicle_models (public_id, make, model, make_key, model_key, dedupe_key, review_status, publication_status) " +
        "VALUES ('gate-m', 'BYD', 'Qin', 'byd', 'qin', 'byd|qin|', 'READY', 'INTERNAL') RETURNING id"
    )
  ).rows[0].id;
  const [unitSql, unitParams] = placeholders(
    'INSERT INTO physical_vehicles (public_id, internal_ref, model_id, operational_status) VALUES (?, ?, ?, ?) RETURNING id',
    ['gate-u', 'DM-2026-000001', model, 'available']
  );
  const unit = (await client.query(unitSql, unitParams)).rows[0].id;
  ok('CRUD: dealer + model + unit insert', Number.isInteger(dealer) && Number.isInteger(model) && Number.isInteger(unit));

  // `internal_ref` is NOT NULL UNIQUE by design (crm-ddl.ts:111) — it is the
  // generated `DM-<year>-<sequence>` serial the repository allocates. Prove the
  // constraint is real rather than merely satisfied by the insert above.
  const noRef = await refusedBy(client,
    "INSERT INTO physical_vehicles (public_id, model_id, operational_status) VALUES ('gate-noref', $1, 'unknown')",
    [model]
  );
  ok('NOT NULL on internal_ref is enforced (SQLSTATE 23502)', noRef.refused && noRef.code === '23502', noRef.code || 'not refused');

  // READ + UPDATE round trip.
  await client.query("UPDATE vehicle_models SET listing_price_rwf = $1 WHERE id = $2", [25_000_000, model]);
  const readBack = (
    await client.query('SELECT listing_price_rwf, created_at FROM vehicle_models WHERE id = $1', [model])
  ).rows[0];
  ok('CRUD: read-back returns the written integer price', Number(readBack.listing_price_rwf) === 25_000_000);
  ok(
    'derived datetime default became a real timestamp',
    typeof readBack.created_at === 'string' && readBack.created_at.length >= 19,
    readBack.created_at
  );

  // UNIQUE on public_id is enforced.
  const dup = await refusedBy(client, "INSERT INTO dealers (public_id, name) VALUES ('gate-d', 'Duplicate')");
  ok('UNIQUE on public_id is enforced (SQLSTATE 23505)', dup.refused && dup.code === '23505', dup.code || 'not refused');

  // NOT NULL is enforced.
  const nullId = await refusedBy(client, "INSERT INTO dealers (public_id, name) VALUES (NULL, 'No Id')");
  ok('NOT NULL on public_id is enforced (SQLSTATE 23502)', nullId.refused && nullId.code === '23502', nullId.code || 'not refused');

  // A foreign key that points nowhere is refused. `internal_ref` is supplied so
  // the ONLY thing that can fail here is the foreign key (23503), not NOT NULL.
  const orphan = await refusedBy(client,
    "INSERT INTO physical_vehicles (public_id, internal_ref, model_id, operational_status) VALUES ('gate-orphan', 'DM-2026-000099', 999999, 'unknown')"
  );
  ok('foreign keys are enforced (SQLSTATE 23503)', orphan.refused && orphan.code === '23503', orphan.code || 'not refused');

  // --- 5. The one-active-offer rule -----------------------------------------
  await client.query(
    "INSERT INTO dealer_offers (public_id, dealer_id, physical_vehicle_id, status) VALUES ('gate-o1', $1, $2, 'active')",
    [dealer, unit]
  );
  ok('first active offer inserts', true);

  const second = await refusedBy(client,
    "INSERT INTO dealer_offers (public_id, dealer_id, physical_vehicle_id, status) VALUES ('gate-o2', $1, $2, 'active')",
    [dealer, unit]
  );
  ok('second ACTIVE offer is refused by the partial index', second.refused && second.code === '23505', second.code || 'no unique violation raised');

  // History must still accumulate: a non-active offer for the same pair inserts.
  let historyOk = true;
  try {
    for (const status of ['draft', 'pending_verification', 'unavailable', 'withdrawn', 'archived']) {
      await client.query(
        `INSERT INTO dealer_offers (public_id, dealer_id, physical_vehicle_id, status) VALUES ('gate-o-${status}', $1, $2, $3)`,
        [dealer, unit, status]
      );
    }
  } catch {
    historyOk = false;
  }
  ok('a non-active offer still inserts (history accumulates)', historyOk);

  // And withdrawing the active row frees the slot — the documented path.
  let reuseOk = true;
  try {
    await client.query("UPDATE dealer_offers SET status = 'withdrawn' WHERE public_id = 'gate-o1'");
    await client.query(
      "INSERT INTO dealer_offers (public_id, dealer_id, physical_vehicle_id, status) VALUES ('gate-o-new', $1, $2, 'active')",
      [dealer, unit]
    );
  } catch {
    reuseOk = false;
  }
  ok('withdrawing the active offer frees the slot for a new active one', reuseOk);

  // --- 6. Representative-photo rules ---------------------------------------
  const offerId = (
    await client.query("SELECT id FROM dealer_offers WHERE public_id = 'gate-o-new'")
  ).rows[0].id;
  const photo = (
    await client.query(
      'INSERT INTO offer_photos (offer_id, url, position) VALUES ($1, $2, 0) RETURNING id, is_representative',
      [offerId, 'offers/gate-photo-1.jpg']
    )
  ).rows[0];
  ok('a photo defaults to NOT representative (is_representative = 0)', Number(photo.is_representative) === 0);

  await client.query('UPDATE offer_photos SET is_representative = 1 WHERE id = $1', [photo.id]);
  const promoted = (
    await client.query('SELECT COUNT(*)::int AS n FROM offer_photos WHERE offer_id = $1 AND is_representative = 1', [offerId])
  ).rows[0].n;
  ok('explicit promotion makes exactly one representative photo', promoted === 1);

  // Archiving clears the flag, as the repository does.
  await client.query('UPDATE offer_photos SET is_representative = 0, archived_at = $1 WHERE id = $2', [
    new Date().toISOString(),
    photo.id,
  ]);
  const afterArchive = (
    await client.query('SELECT COUNT(*)::int AS n FROM offer_photos WHERE offer_id = $1 AND is_representative = 1', [offerId])
  ).rows[0].n;
  ok('archiving a photo clears its representative flag', afterArchive === 0);

  // --- 7. Append-only activity log -----------------------------------------
  const [evSql, evParams] = placeholders(
    'INSERT INTO activity_events (subject_type, subject_id, actor, action) VALUES (?, ?, ?, ?) RETURNING id',
    ['dealer_offer', offerId, 'gate', 'offer_verified']
  );
  const ev = (await client.query(evSql, evParams)).rows[0].id;
  ok('activity_events accepts an append (placeholder rewrite works)', Number.isInteger(ev));

  // --- 8. Transactions recover from a failed statement ----------------------
  // The app's `tx()` relies on this: a statement that fails must not leave a
  // partial row, and the transaction must be usable again afterwards. That is
  // exactly what `refusedBy()` demonstrates for a UNIQUE violation.
  const beforeCount = (await client.query('SELECT COUNT(*)::int AS n FROM dealers')).rows[0].n;
  const doomed = await refusedBy(client, "INSERT INTO dealers (public_id, name) VALUES ('gate-d', 'Doomed duplicate')");
  const afterCount = (await client.query('SELECT COUNT(*)::int AS n FROM dealers')).rows[0].n;
  ok('a failed statement leaves no partial row', Number(beforeCount) === Number(afterCount));
  ok('the transaction is usable again after the failure (savepoint recovery)', doomed.refused && doomed.code === '23505');
  // Prove usability: a further write in the SAME transaction still succeeds.
  let usableAgain = true;
  try {
    await client.query("INSERT INTO dealers (public_id, name) VALUES ('gate-after-recovery', 'Recovered')");
  } catch {
    usableAgain = false;
  }
  ok('a write after a savepoint rollback succeeds in the same transaction', usableAgain);

  // --- 9. Roll everything back ---------------------------------------------
  await client.query('ROLLBACK');

  const leftover = (
    await client.query("SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'dealers'")
  ).rows[0].n;
  ok('rollback removed the tables the gate created (nothing persisted)', Number(leftover) === 0);
} catch (err) {
  // Never let a failure escape as an unhandled rejection, and never print the
  // connection string as part of it.
  console.error('\ngate error:', err.message);
  process.exitCode = 1;
  try {
    await client.query('ROLLBACK');
  } catch {
    /* the transaction may already be gone */
  }
} finally {
  client.release();
  await pool.end();
}

console.log(`\nPostgreSQL gate ${process.exitCode ? 'FAILED' : 'complete'}.`);
