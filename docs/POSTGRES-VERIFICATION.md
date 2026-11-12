# PostgreSQL verification (disposable instance)

The 17H–17J work adds broker applications, customer roles, vehicle requests and
the WhatsApp distribution queue. Their DDL is written once in SQLite flavour and
translated for PostgreSQL by `engineSql()`, but it has **never executed against a
real PostgreSQL server**. This page is how that gap is closed before the DDL is
applied to production (audit issues C1 and C6).

Nothing here touches production. The verification suite refuses any database
that is not provably disposable.

## What is verified

`npm run test:postgres` runs `src/tests/postgres/whatsapp-postgres.pgtest.ts`
against the application's own repository code (not a copy of its SQL):

- the translated DDL executes in the app's real order (customer → employee →
  work → WhatsApp → broker application → vehicle request);
- re-running the DDL is a no-op, including after data exists;
- the additive columns production is missing (`customers.whatsapp_opt_in*`,
  `vehicle_request_distributions` lease/retry fields) are present;
- `UNIQUE (customer_id, role)` and the foreign keys are enforced by PostgreSQL
  itself (SQLSTATE `23505` / `23503`), not only by repository pre-checks;
- two concurrent workers claiming the same queued row: exactly one wins;
- a live lease is left alone, an expired lease is returned to `QUEUED`;
- `AMBIGUOUS` is settled only by an explicit decision or a delivery receipt, and
  a settled row cannot be overwritten;
- a transaction rolls back completely.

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

## Current status on this machine (checked 2026-11-11)

No local PostgreSQL was found, so the suite has **not** been executed here yet:

- `psql`, `pg_ctl`, `pg_isready`, `initdb`, `postgres`, `docker` — not on `PATH`
- no `*postgres*` Windows service
- no WSL distribution (`wsl --install` has never run)
- `winget` 1.29.380 **is** available

Installing system software was not done without owner approval. Either option
below takes about five minutes.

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
