# Production preflight — B6/B7/B8 (17H–17J WhatsApp broker distribution)

**Status: NOT EXECUTED.** This is an owner-gated checklist. Nothing here may be
run against production Supabase, Vercel, or Meta until the owner explicitly
approves it. It contains no credentials and must never be committed with any.

The application creates its schema additively on boot (`src/db/*-schema.ts`
queue init tasks; the first query runs them). `npm run migrate` runs the same
init tasks explicitly, through the shared driver and its advisory lock, so the
schema can be applied before traffic switches. Either path is safe after a
verified backup; the explicit command is preferred because it fails loudly and
verifies the required tables and columns before returning.

---

## B6 — additive DDL and execution order

### What is added

New tables (all `CREATE TABLE IF NOT EXISTS`):

| Table | Owner module |
|---|---|
| `customers`, `customer_leads`, `customer_consent_events` | `customer-ddl.ts` |
| `customer_roles` | `crm-ddl.ts` |
| `employee_whatsapp_numbers`, `whatsapp_conversations`, `whatsapp_messages`, `whatsapp_conversation_notes`, `whatsapp_manual_sends`, `whatsapp_webhook_events` | `whatsapp-ddl.ts` |
| `broker_applications` | `broker-application-ddl.ts` |
| `vehicle_requests`, `vehicle_request_brokers`, `vehicle_request_distributions`, `whatsapp_templates` | `vehicle-request-ddl.ts` |

Additive columns (only added when missing):

| Table | Columns |
|---|---|
| `customers` | `whatsapp_opt_in`, `whatsapp_opt_in_at`, `whatsapp_opt_in_source`, `whatsapp_opt_out_at` (plus the other `CUSTOMER_ADDITIONS`) |
| `vehicle_requests` | `whatsapp_template_parameters` |
| `vehicle_request_distributions` | `skip_reason`, `retry_count`, `next_retry_at`, `claimed_by`, `claimed_at`, `lease_expires_at` |
| `whatsapp_messages` | `phone_number_id`, `employee_id`, `conversation_id` |
| `whatsapp_conversations` | `handling_mode`, `handling_changed_by`, `handling_changed_at` |

Nothing existing is dropped, renamed or rewritten. No row is migrated or
back-filled.

### Execution order (must match the application)

1. `CORE_DDL` (`cars`, `leads`, …) — always first.
2. Customer schema (`customers`, `customer_leads`, `customer_consent_events`).
3. CRM / partnership / finance / loan schema.
4. Employee schema.
5. Work schema.
6. WhatsApp schema.
7. Broker application schema.
8. Vehicle request schema.

Customer must precede CRM/partnership/finance because those tables declare
PostgreSQL foreign keys to `customers(id)` (finding F1). The application already
enforces this: `crm-schema.ts` queues `ensureCustomerSchema()` before its own
work, and `app.ts` calls the remaining `ensure*Schema()` functions in the order
above. Do not reorder the calls.

### Why it is safe to run twice

- Every table uses `CREATE TABLE IF NOT EXISTS`; every index uses
  `CREATE INDEX IF NOT EXISTS`; every column is checked against
  `information_schema.columns` before `ALTER TABLE … ADD COLUMN`.
- Concurrent cold starts are serialized with a transaction-scoped PostgreSQL
  advisory lock (`pg_advisory_xact_lock`). Without it, two instances racing on
  `CREATE TABLE IF NOT EXISTS` can raise `23505` on
  `pg_class_relname_nsp_index`; the lock makes the second wait, after which every
  statement is a no-op. `23505` is deliberately **not** swallowed, because it
  also covers genuine application unique violations.
- `src/tests/postgres/whatsapp-postgres.pgtest.ts` verifies the order,
  idempotency, additive columns, uniqueness, foreign keys, transaction rollback,
  and two concurrent initializations.

### Preflight checks

- [ ] Take and verify a backup (see Backup and recovery).
- [ ] Run `npm run test:postgres` against a **staging clone** of production
      (`TEST_DATABASE_URL` must be loopback or named in `PG_GATE_ALLOW_HOST`;
      the suite refuses Supabase).
- [ ] Confirm the production Supabase project has no lock or long-running
      transaction that would block `CREATE TABLE`.
- [ ] Confirm the connection string uses the direct database connection for the
      migration window (the transaction pooler is fine for the app, but use a
      direct connection for `pg_dump`).
- [ ] After owner approval, run the explicit migration:
      `. .\scripts\load-prod-env.ps1 -ExpectedProjectRef <ref>`, then
      `npm run migrate -- --confirm-production --backup-verified --backup-file <dump> --backup-sha256 <hex>`.
      The command validates the backup's PGDMP magic, SHA-256, and source
      database name before it imports the database layer.
- [ ] Deploy only after the owner signs off.

### Post-deploy verification

- [ ] `GET /api/health` returns `status: "ok"`, `db: "postgres"`, and a real
      database read (the route executes `SELECT 1`; a failed init returns 503).
- [ ] The tables above exist.
- [ ] `customers` has the four WhatsApp consent columns.
- [ ] `vehicle_requests.whatsapp_template_parameters` exists.
- [ ] `vehicle_request_distributions` has the lease/retry columns.
- [ ] A second request (or a redeploy) does not error and does not duplicate
      objects.

---

## B7 — Vercel plan and cron availability

`vercel.json` declares four crons:

| Path | Schedule | Purpose |
|---|---|---|
| `/api/cron/whatsapp-distribution` | `*/10 * * * *` | Recover expired leases and send due `QUEUED` rows |
| `/api/cron/whatsapp-webhook-events` | `*/1 * * * *` | Process durably queued inbound webhook events |
| `/api/cron/charging` | `0 1 * * *` | Daily catalog sync (skips when `CHARGING_ENABLED` is unset) |
| `/api/cron/discovery` | `0 2 * * *` | Daily discovery run |

**Plan requirement.** Vercel Hobby allows only daily cron schedules (and a
small number of cron jobs). The sub-daily `*/10` and `*/1` schedules therefore
require at least a Pro plan, or an external scheduler calling the same routes.
Confirm this in the Vercel dashboard before launch; a Hobby deployment will not
run distribution or webhook recovery often enough.

`vercel.json` sets `maxDuration: 60` for `api/index.js`. Both WhatsApp crons run
one bounded pass and return; they do not loop. A hung Meta call is bounded by
`WA_API_TIMEOUT_MS` (default 15 s, max 30 s), so it cannot consume the whole
60 s window.

`CRON_SECRET` is sent by Vercel as `Authorization: Bearer <secret>`; the route
returns 401 on a mismatch. In development without the secret the routes stay
callable.

### Preflight checks

- [ ] Vercel project plan is Pro (or higher), or an external scheduler is in
      place and documented.
- [ ] `CRON_SECRET` is set in the Vercel environment (Production and Preview as
      intended) and is not in the repository.
- [ ] `vercel.json` is deployed with the expected four cron entries.
- [ ] Cron invocations appear in the Vercel dashboard after the first interval.
- [ ] Manual check:
      `curl -H "Authorization: Bearer $CRON_SECRET" https://<host>/api/cron/whatsapp-distribution`
      returns `{ "ok": true, … }`; the same call without the header returns 401.
- [ ] `GET /api/cron/whatsapp-webhook-events` processes queued events without
      error.
- [ ] The deployment region is acceptable for the Supabase region (latency).

---

## B8 — environment variables and safe validation

Set all values in the Vercel project environment (server-side only). Never put
them in `public/`, frontend assets, logs, screenshots, or source control.

### Required for the CRM / database

| Variable | Notes |
|---|---|
| `ADMIN_PASSWORD` | Strong, unique. The app refuses weak/default values where enforced. |
| `SESSION_SECRET` | Random, long. Signs admin session cookies. |
| `DATABASE_URL` | Supabase Postgres connection string. Prefer the transaction pooler for serverless. |
| `DB_ENGINE` | Set `postgres` explicitly. (On Vercel a URL alone is accepted, but explicit is clearer and matches the incident guard.) |

`SUPABASE_DB_URL` is an alias for `DATABASE_URL`; use one, not both. A local
checkout with a URL but no `DB_ENGINE=postgres` refuses to start by design
(`docs/INCIDENT-PRODUCTION-CONTACT.md`).

### Required for WhatsApp

| Variable | Notes |
|---|---|
| `WA_ACCESS_TOKEN` | Meta system-user token with `whatsapp_business_messaging` and `whatsapp_business_management`, access to every configured number/WABA. |
| `WA_VERIFY_TOKEN` | The exact verify token configured in the Meta app. |
| `WA_APP_SECRET` | Required in production. Without it, inbound webhook signature verification is refused. |
| `WA_PHONE_NUMBER_ID` | Default sending number where applicable. Multi-number deployments also register numbers in Admin → WhatsApp and verify each with Meta. |
| `WA_API_VERSION` | Defaults to `v26.0`; confirm the currently supported version before live activation. |
| `WA_API_TIMEOUT_MS` | Optional; default 15,000 ms, bounded 1,000–30,000 ms. |

### Required for cron

| Variable | Notes |
|---|---|
| `CRON_SECRET` | Must match what Vercel sends. Without it in production, the routes reject requests. |

### Required if Supabase Storage is used

| Variable | Notes |
|---|---|
| `SUPABASE_URL` | Project URL. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-side only. Production uploads are refused when storage is unconfigured; there is no `/tmp` fallback. |

### Optional

| Variable | Notes |
|---|---|
| `CHARGING_ENABLED` | When unset, the charging cron returns `{ ok: true, skipped: true }` and makes no paid calls. |
| `GEMINI_API_KEY` / `OPENAI_API_KEY` | Only if the AI reply path is enabled. Tests blank them. |
| `LOGIN_MAX_ATTEMPTS` | Failed admin logins per IP per 15 minutes. |

### Safe validation (no real messages)

Run these after the deployment, before enabling live traffic:

- [ ] `GET /api/health` → `status: "ok"`, `db: "postgres"`,
      `storage: "supabase"` (or `"local"` off production),
      `storagePersistent: true`, and the expected commit SHA.
- [ ] `GET /api/whatsapp/status` (admin session) → `configured: true`,
      `missing: []`, `signatureConfigured: true`, `connectedNumbers >= 1`.
- [ ] Admin login works and a non-admin cannot reach admin-only routes.
- [ ] Meta webhook verification:
      `GET /api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=<token>&hub.challenge=test`
      returns `test`.
- [ ] Meta webhook signature:
      a `POST /api/whatsapp/webhook` with a valid `X-Hub-Signature-256` is
      accepted; the same body with an invalid/missing signature is rejected in
      production.
- [ ] `GET /api/cron/whatsapp-distribution` with the bearer secret returns
      `{ ok: true, … }`; without it returns 401.
- [ ] No secret appears in logs, error responses, the browser bundle, or the
      repository (`git grep` for the variable names, not values).
- [ ] The owner performs a controlled Meta test with an internal number before
      any real broker distribution.

---

## Backup and recovery plan

### Before applying the schema

1. **Take and verify the backup** with the repository tool. It dumps, restores
   into a disposable loopback PostgreSQL 17 database, and compares schemas,
   extensions, tables, columns, indexes, constraints, sequences, sequence state,
   and every public table row count:
   ```powershell
   $pg17 = '<PostgreSQL 17 bin>'
   .\scripts\backup-verify.ps1 `
     -SourceUrl $env:SUPABASE_DB_URL `
     -BackupPath C:\secure\derrick-prod-<timestamp>.dump `
     -VerifyUrl 'postgres://postgres@127.0.0.1:5433/derrick_restore' `
     -PgBin $pg17 -ConfirmProduction -CleanVerify -DropVerifyDatabase
   ```
   The restore excludes only the Supabase-platform `vault` / `supabase_vault`
   objects, which are not installable on a vanilla PostgreSQL server; it applies
   the exclusion to a temporary `--use-list` copy and never modifies the dump.
   The 2026-11-15 run verified 7 schemas, 41 tables, 573 columns, 146 indexes,
   107 constraints, 39 sequences, and 94 rows.
2. **Record the backup path and SHA-256.** The migration command requires both
   the path and, when supplied, the SHA-256.
3. **Record a baseline.** Capture `\dt`, `\d customers`, and row counts for the
   core tables. This is the comparison point after the migration.

### Apply

Preferred: run the explicit migration before switching traffic, with the owner's
approval:

```powershell
. .\scripts\load-prod-env.ps1 -ExpectedProjectRef <ref>
npm run migrate -- --confirm-production --backup-verified `
  --backup-file C:\secure\derrick-prod-<timestamp>.dump `
  --backup-sha256 <hex>
Remove-Item Env:SUPABASE_DB_URL, Env:DB_ENGINE
```

`scripts/migrate.ts` refuses a non-loopback target without
`--confirm-production`, `--backup-verified`, and `--backup-file`; it checks the
dump's PGDMP magic, its SHA-256 when supplied, and that the archive's source
database matches the target. It prints only host/port/database, never the
password.

The application's init tasks remain a safe fallback: they run on the first query
after deploy and use the same advisory lock. To force them, hit
`GET /api/health` once and confirm 200. Do not hand-edit production DDL.

### Recovery

- **Code rollback is safe.** The change is additive; the previous application
  ignores the new tables and columns. Redeploy the previous commit if the new
  one misbehaves.
- **Schema creation fails loudly.** A genuine DDL error (permissions, disk,
  lock timeout) is not swallowed; `/api/health` returns 503 and the process
  reports the error. Fix the cause and redeploy, or restore the backup.
- **Never drop columns or tables in production** to "roll back" without an
  explicit owner decision and a fresh verified backup. Dropping would destroy
  consent history and distribution audit rows.
- **Concurrent starts** are safe because of the advisory lock; if a deploy
  overlaps, the second instance waits for the first schema transaction.
- **Ambiguous rows survive a rollback.** `vehicle_request_distributions` and
  `whatsapp_manual_sends` rows in `AMBIGUOUS` remain reviewable; do not bulk
  reset them.

### After recovery

- [ ] `/api/health` returns 200.
- [ ] The expected tables/columns exist.
- [ ] No duplicate objects were created.
- [ ] `AMBIGUOUS` rows are still present and unreconciled.
- [ ] Cron runs and returns `{ ok: true }`.

---

## Owner sign-off

- [ ] B6 DDL reviewed and approved for production.
- [ ] B7 Vercel plan and cron schedules confirmed.
- [ ] B8 environment variables set and validated without sending real messages.
- [ ] Backup taken and fully restore-verified (schemas, tables, columns, indexes, constraints, sequences, row counts).
- [ ] Controlled Meta test completed with an internal number.
- [ ] Production deployment approved.

Until every box is checked, production remains on the pre-17H commit and no
WhatsApp distribution is enabled.
