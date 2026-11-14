# PostgreSQL verification (disposable instance)

The 17H–17J work adds broker applications, customer roles, vehicle requests and
the WhatsApp distribution queue. Their DDL is written once in SQLite flavour and
translated for PostgreSQL by `engineSql()`. The original 9-check gate was run
against PostgreSQL 16.15 on 2026-11-11; the fresh-database boot-order defect F1
was fixed and the original 9 checks passed again. The gate was then expanded for
webhook, manual-send and concurrent-start reliability. On 2026-11-14 the full
**15-check** suite passed against a fresh disposable PostgreSQL 16.15 database
on loopback.

Nothing here touches production. The verification suite refuses any database
that is not provably disposable.

## What is verified

`npm run test:postgres` runs `src/tests/postgres/whatsapp-postgres.pgtest.ts`
against the application's own repository code (not a copy of its SQL):

- the translated DDL executes in the app's real order (customer → CRM →
  employee → work → WhatsApp → broker application → vehicle request);
- re-running the DDL is a no-op, including after data exists;
- the additive columns production is missing (`customers.whatsapp_opt_in*`,
  `vehicle_request_distributions` lease/retry fields) are present;
- `UNIQUE (customer_id, role)` and the foreign keys are enforced by PostgreSQL
  itself (SQLSTATE `23505` / `23503`), not only by repository pre-checks;
- two concurrent workers claiming the same queued row: exactly one wins;
- a live lease is left alone, an expired lease is returned to `QUEUED`;
- `AMBIGUOUS` is settled only by an explicit decision or a delivery receipt, and
  a settled row cannot be overwritten;
- a transaction rolls back completely;
- two concurrent schema initializations racing to create the same table are
  serialized by the transaction-scoped advisory lock and both succeed.

The suite deletes the rows it creates; the schema stays. If a run crashes
mid-way, drop the database and recreate it (commands below) — it is disposable.

## Safety rules

- `TEST_DATABASE_URL` is read from the shell, **never** from `.env` (which holds
  the production Supabase URL).
- The target host must be loopback (`127.0.0.1`, `localhost`, `::1`) or named
  exactly in `PG_GATE_ALLOW_HOST` for a throwaway container.
- A host that looks like Supabase is always refused.
- The default `npm test` blanks every database URL, so the normal suite can
  never reach a server. Only `npm run test:postgres` connects.

## Current status (2026-11-14)

- PostgreSQL 16.15 is running on loopback port 5432 on the owner's Windows machine.
- The full **15-check** suite passed against a freshly created disposable
  database owned by a non-superuser role (`derrick_gate`), then the database and
  role were dropped.
- Command used (PowerShell):
  ```powershell
  $env:TEST_DATABASE_URL='postgres://derrick_gate:gatepass@127.0.0.1:5432/derrick_gate'
  npm run test:postgres
  Remove-Item Env:TEST_DATABASE_URL
  ```
- Re-run this against a newly created disposable loopback database before a
  production migration. Do not point it at Supabase or any persistent business
  database. See `docs/PRODUCTION-PREFLIGHT-B6-B8.md` for the backup and
  recovery gate.

## Option A — winget (native, no Docker)

```powershell
# 1. Install PostgreSQL 16 (accepts defaults; remember the superuser password,
#    or use -A trust below on the throwaway cluster only).
winget install --id PostgreSQL.PostgreSQL.16 --accept-source-agreements --accept-package-agreements

# 2. Create and start a throwaway cluster on port 55432, in the temp folder.
$pg   = 'C:\Program Files\PostgreSQL\16\bin'
$data = Join-Path $env:TEMP 'derrick-pg-gate'
& "$pg\initdb.exe" -D $data -U postgres -A trust --encoding=UTF8
& "$pg\pg_ctl.exe" -D $data -o '-p 55432' -l (Join-Path $env:TEMP 'derrick-pg-gate.log') start
& "$pg\createdb.exe" -h 127.0.0.1 -p 55432 -U postgres derrick_gate

# 3. Run the verification (URL scoped to this one command).
$env:TEST_DATABASE_URL='postgres://postgres@127.0.0.1:55432/derrick_gate'
npm run test:postgres
Remove-Item Env:TEST_DATABASE_URL

# 4. Stop and remove the throwaway cluster.
& "$pg\pg_ctl.exe" -D $data stop -m fast
Remove-Item -Recurse -Force $data
```

`-A trust` is acceptable **only** for this loopback, temporary cluster. Never
use it for a shared or production server.

## Option B — Docker Desktop

```powershell
docker run --rm -d --name derrick-pg-gate -e POSTGRES_PASSWORD=gate -p 55432:5432 postgres:16

# Wait until it accepts connections, then create the database.
docker exec derrick-pg-gate pg_isready -U postgres
docker exec derrick-pg-gate createdb -U postgres derrick_gate

$env:TEST_DATABASE_URL='postgres://postgres:gate@127.0.0.1:55432/derrick_gate'
npm run test:postgres
Remove-Item Env:TEST_DATABASE_URL

docker rm -f derrick-pg-gate
```

If the container is reachable only by a non-loopback hostname, add it explicitly:

```powershell
$env:PG_GATE_ALLOW_HOST='my-throwaway-host'
```

## After a green run

A passing run is the evidence required before the additive 17H–17J DDL is
applied to production. Applying it is still a separate, **owner-gated** step:
either pre-apply it explicitly (recommended) or accept the first-boot
`ensure*Schema()` path after deploy. This suite never writes to production.
Follow `docs/PRODUCTION-PREFLIGHT-B6-B8.md` for the backup, deploy and recovery
sequence.

## Durable WhatsApp webhook queue (added 2026-11-12)

The PostgreSQL gate also verifies the `whatsapp_webhook_events` table created by
`ensureWhatsAppSchema()`:

- Duplicate payload digests are idempotent (`ON CONFLICT(event_key) DO NOTHING`).
- Two concurrent workers cannot both claim one queued event.
- An expired processing lease is moved to `AMBIGUOUS`, not requeued, because a reply may already have been sent.
- An owner review closes an ambiguous event without replaying its payload.

These assertions live in `src/tests/postgres/whatsapp-postgres.pgtest.ts` and
passed in the 15-check run on 2026-11-14.

## Manual WhatsApp reply idempotency (added 2026-11-12)

The PostgreSQL gate now also exercises `whatsapp_manual_sends`:

- A repeated `Idempotency-Key` maps to the same row and cannot trigger a second send.
- A confirmed Meta acceptance is persisted as `SENT` with the WAMID.
- A killed handler is recovered to `AMBIGUOUS`; it is never automatically resent.
- Owner review is audited and does not itself resend the message.

The repository-level assertions are in `src/tests/postgres/whatsapp-postgres.pgtest.ts`.

## Concurrent cold start (added 2026-11-14)

Two independent `PgDriver` instances run the same DDL at the same moment, each
through its own `addInit` chain. PostgreSQL 16.15 was measured to raise `23505`
on `pg_class_relname_nsp_index` when two sessions run `CREATE TABLE IF NOT
EXISTS` concurrently. The driver now serializes init tasks with a
transaction-scoped advisory lock (`pg_advisory_xact_lock`), so the second
instance waits and then runs a true no-op. The test asserts both initializations
succeed and exactly one table exists.

## Total

The PostgreSQL gate contains **15 checks**: the original 9
schema/distribution checks, 3 manual-send
idempotency/reconciliation/recovery checks, 2 durable webhook queue checks, and
1 concurrent cold-start check. All 15 passed on PostgreSQL 16.15 on 2026-11-14
against a fresh disposable database.

## Production backup restore verification (2026-11-15)

A disposable PostgreSQL 17.11 server (loopback port 5433) was set up from the
EDB Windows binaries to match the production server version.
`scripts/backup-verify.ps1` was extended to:

- dump the source with `pg_dump --format=custom`;
- restore into a fresh loopback PostgreSQL 17 database;
- exclude only the Supabase-platform `vault` / `supabase_vault` objects through
  a temporary `--use-list` copy (the original dump is never modified);
- compare schemas, extensions, tables, columns, indexes, constraints,
  sequences, sequence state, and every public table row count.

The production run verified 7 schemas, 41 tables, 573 columns, 146 indexes,
107 constraints, 39 sequences, and 94 rows. The backup is
`derrick-prod-backup-20261115-010213.dump` (495,314 bytes, SHA-256
`E040F51A1AFFA9D39C612764A93EDE0D52C220A263224CFD37559CAE476C9176`).

`supabase_vault` is a Supabase-specific extension (Rust/pgrx, with platform
dependencies); it is not installable on a vanilla PostgreSQL server. Excluding
its four archive entries (schema, extension, comment, and `vault.secrets` data)
does not affect application tables, which live in `public`.

`scripts/migrate.ts` now validates the backup named by `--backup-file`: PGDMP
magic, SHA-256 (when `--backup-sha256` is supplied), and the source database
name recorded in the archive. `--backup-verified` alone is no longer accepted
for a non-loopback target.

`scripts/load-prod-env.ps1` loads exactly one `SUPABASE_DB_URL` from `.env`,
checks the Supabase project reference against an expected value, cross-checks
`SUPABASE_URL`, clears `DATABASE_URL`, and prints only a redacted target. It
must be dot-sourced so the variables apply to the migration command.
