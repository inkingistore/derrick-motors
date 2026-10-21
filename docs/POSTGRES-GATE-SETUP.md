# Disposable PostgreSQL for the CRM release gate

**Status: RUN AND PASSED (2026-10-21).** The gate was executed against a disposable
local PostgreSQL 16.15 using the procedure below and passed with exit code 0. The full
output is preserved in `docs/POSTGRES-GATE-RESULT.md`. Re-run this procedure whenever
the schema or the translation changes.

This document is the setup procedure for a throwaway PostgreSQL that the gate
(`tools/crm-postgres-gate.mjs`) can run against.

---

## 1. Environment findings (measured, not assumed)

| Check | Result |
|---|---|
| `psql` / `postgres` / `pg_ctl` / `initdb` on `PATH` | **absent** |
| `docker` / `podman` | **absent** |
| `choco` / `scoop` | **absent** |
| `winget` | present (`WindowsApps\winget.exe`) |
| `wsl.exe` | present, but **no distribution installed** (`wsl -e echo ok` prints only help) |
| anything listening on `127.0.0.1:5432` | **nothing** |
| installed PostgreSQL under `Program Files` | **none** |
| current process **elevated** | **No** |
| `pg` client library in `node_modules` | present (8.23.1) — the gate can connect |
| `embedded-postgres` (npm) | only **beta** versions exist (174 versions, all `-beta`) — not used |

**Resolution:** none was installed and the process is not elevated, so no *system-wide*
install was possible. The no-installer binary archive in §2 needs neither, and was the
path used. SQLite was **not** substituted — the gate requires real PostgreSQL.

---

## 2. Recommended: official no-installer binaries (no admin, no service)

EnterpriseDB publishes a **zip archive** of the PostgreSQL binaries that runs from a
folder. No installer, no Windows service, no administrator rights. **Selected version:
16.15-1** (the newest stable 16.x; 16.16+ do not exist). Verified reachable: a `HEAD`
request returns **200** with a size of **332,441,502 bytes (317.0 MB)**.

```powershell
# 1. A scratch folder. Keep it OUTSIDE the repository.
$pg = "$env:LOCALAPPDATA\pg-gate"
New-Item -ItemType Directory -Force -Path $pg | Out-Null

# 2. Download and expand the official no-installer binaries.
$zip = "$pg\pgsql-binaries.zip"
Invoke-WebRequest -Uri 'https://get.enterprisedb.com/postgresql/postgresql-16.15-1-windows-x64-binaries.zip' -OutFile $zip
Expand-Archive -Path $zip -DestinationPath $pg -Force

# 3. A THROWAWAY password, written to a file so it never appears on a command line
#    or in any output. Never reuse this in production.
$pwfile = "$pg\.gate-pw.tmp"
$bytes = New-Object 'byte[]' 24
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$pw = ([Convert]::ToBase64String($bytes) -replace '[^A-Za-z0-9]','').Substring(0,28)
Set-Content -Path $pwfile -Value $pw -NoNewline -Encoding ascii

# 4. Initialise a DISPOSABLE cluster, bound to loopback, with PASSWORD auth
#    (scram-sha-256, never trust), own data dir, own port.
$data = "$pg\data"
& "$pg\pgsql\bin\initdb.exe" -D $data -U postgres `
    --auth-host=scram-sha-256 --auth-local=scram-sha-256 `
    --encoding=UTF8 --pwfile=$pwfile

# 5. Reinforce the bind in the config too, so a bare `pg_ctl start` stays loopback.
Add-Content -Path "$data\postgresql.conf" -Encoding ascii -Value @"

listen_addresses = '127.0.0.1'
port = 55432
password_encryption = 'scram-sha-256'
"@

# 6. Start it detached (its own process, so it survives the shell that launched it).
Start-Process -FilePath "$pg\pgsql\bin\pg_ctl.exe" `
    -ArgumentList @('-D', $data, '-l', "$pg\server.log", 'start') -WindowStyle Hidden

# 7. Create the throwaway database.
$env:PGPASSWORD = (Get-Content $pwfile -Raw).Trim()
& "$pg\pgsql\bin\createdb.exe" -h 127.0.0.1 -p 55432 -U postgres crm_gate
Remove-Item Env:PGPASSWORD
```

Then run the gate (§4).

```powershell
# 8. Stop it when finished, and VERIFY it stopped before deleting anything.
& "$pg\pgsql\bin\pg_ctl.exe" -D $data -m fast stop
Get-Process postgres -ErrorAction SilentlyContinue   # must print nothing
Get-NetTCPConnection -LocalPort 55432 -State Listen -ErrorAction SilentlyContinue  # must print nothing
Test-Path "$data\postmaster.pid"                     # must be False

# 9. Only then remove the folder — and only after confirming the path resolves to
#    exactly "$env:LOCALAPPDATA\pg-gate" (outside the repo) and holds only files
#    created for this test.
Remove-Item -Recurse -Force "$pg"
```

**Why loopback + a throwaway password + a non-default port:** the cluster is only
reachable from this machine, holds no real data, and its credential is used nowhere
else. **Never** use these settings for anything reachable from a network.

---

## 3. Alternative: `winget` (needed admin, installs a service)

If you prefer a managed install, `winget` offers PostgreSQL 16/17/18. This installs a
**Windows service** and **requires elevation**, so it is a bigger change than §2 and
should be an explicit choice:

```powershell
# Run from an ELEVATED PowerShell.
winget install --id PostgreSQL.PostgreSQL.16 --source winget
```

Then create only the throwaway database (do **not** use an existing real database):

```powershell
& "C:\Program Files\PostgreSQL\16\bin\createdb.exe" -h 127.0.0.1 -p 5432 -U postgres crm_gate
```

Prefer §2: it touches no system state.

---

## 4. Running the gate

The gate accepts a target only when the host is **loopback** or is **explicitly named**
in `CRM_GATE_ALLOW_HOST`, and it refuses Supabase unconditionally. It never reads
`.env`.

```powershell
# Loopback target. The variable is set for this command only and then removed.
$env:DATABASE_URL='postgres://postgres:postgres@127.0.0.1:55432/crm_gate'
node tools/crm-postgres-gate.mjs
Remove-Item Env:DATABASE_URL
```

```cmd
:: cmd.exe — value scoped to this single invocation.
set "DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55432/crm_gate" && node tools/crm-postgres-gate.mjs
```

The gate prints the **redacted** target (`127.0.0.1:55432/crm_gate`), never the
password, then `PASS`/`FAIL` per property. It runs everything inside one transaction
and **rolls back**, so the database is left as found and the test tables do not
persist. Exit code 0 with every line `PASS` is the gate.

---

## 5. What the gate now covers

Running against real PostgreSQL exercises, in this order:

1. **Offline preconditions** — the gate re-reads `src/db/driver.ts` and fails if its
   rewrites changed, so an inline translation can never silently drift.
2. **Schema creation** — the real `CRM_DDL` translated by the real rewrite rules.
3. **Idempotency** — the DDL runs twice without error (the `ensureCrmSchema()` path
   re-queues it on every cold start).
4. **All six tables** exist, per `information_schema`.
5. **Additive migrations** — `CRM_ADDITIONS` applies, and re-running is a no-op.
6. **The partial unique index** — exists, its predicate is a real `WHERE`, and it is
   exactly `status = 'active'` (not weakened to a full `UNIQUE`).
7. **CRUD** — insert, read-back, update of a whole-RWF integer price; derived
   `datetime` default becomes a real timestamp.
8. **Constraints** — `UNIQUE` (23505), `NOT NULL` (23502), foreign keys (23503).
9. **The one-active-offer rule** — a second active offer is refused; non-active offers
   still insert (history accumulates); withdrawing frees the slot.
10. **Representative-photo rules** — defaults to not representative, explicit promotion
    makes exactly one, archiving clears the flag.
11. **The append-only activity log** and the driver's `?`→`$n` placeholder rewrite.
12. **Transactions** — a rolled-back savepoint leaves no partial row.
13. **Rollback** — the tables the gate created are gone, so nothing persisted.

---

## 6. Household rules

- **Never** point this at Supabase or production. The gate refuses it, and
  `CRM_GATE_ALLOW_HOST` does not override the Supabase refusal.
- **Never** export `DATABASE_URL` into a shell that other tools inherit — set it for
  the single command (as shown) and remove it after.
- **Never** reuse a database that holds anything real. Create `crm_gate`.
- **Do not** add a dotenv import to the gate, and do not run it with
  `node --env-file=.env`: the checkout's `.env` sets `SUPABASE_DB_URL`, and the gate's
  safety depends on never loading it.
