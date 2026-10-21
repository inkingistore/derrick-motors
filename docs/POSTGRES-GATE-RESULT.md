# PostgreSQL gate — executed result

**Date:** 2026-10-21
**Result:** **PASS — exit code 0, every assertion PASS (37 assertions).**
**Server:** disposable local PostgreSQL **16.15** (official EDB no-installer binaries),
`postgresql-16.15-1-windows-x64-binaries.zip` (332,441,502 bytes).
**Binding:** `127.0.0.1` **only**, port **55432** (non-default).
**Auth:** `scram-sha-256` password auth (NOT `trust`); a throwaway credential used for
this test only, never reused in production, never printed.
**Database:** the disposable `crm_gate` only.
**Production:** never contacted; no Supabase URL or credential was read or used.

**Command**

```
$env:DATABASE_URL='postgres://postgres:<throwaway>@127.0.0.1:55432/crm_gate'
node tools/crm-postgres-gate.mjs
Remove-Item Env:DATABASE_URL
```

The variable was supplied to that process only and removed afterwards, on success and
on failure.

**Two defects found in the gate script itself (not in the CRM schema), and fixed:**

1. A seed `INSERT INTO physical_vehicles` omitted `internal_ref`, which `CRM_DDL`
   declares `TEXT NOT NULL UNIQUE` (`src/db/crm-ddl.ts:111`). The gate failed loudly
   with SQLSTATE 23502 — correct behaviour for the database, a bug in the harness.
   Fixed by supplying the real `DM-<year>-<sequence>` serial
   (`src/services/crm-identity.ts:48-49`) and by adding an explicit assertion that the
   NOT NULL constraint is enforced.
2. An expected-failure probe left the transaction aborted, so later statements were
   ignored ("current transaction is aborted"). Fixed by isolating every
   expected-failure probe in its own `SAVEPOINT` (`refusedBy()`), which also proves the
   recovery behaviour the application's `tx()` depends on.

**Independent post-run verification:** after the gate, the disposable database held
**0** tables — the `ROLLBACK` genuinely persisted nothing.

**What this proves:** the CRM schema translates and executes on real PostgreSQL; the
partial unique index keeps the one-active-offer rule while history accumulates and a
withdrawal frees the slot; constraints (`23505`/`23502`/`23503`) are real; CRUD,
transactions and rollback work; representative-photo rules hold; photo references
round-trip; and the activity log accepts appends.

**The PostgreSQL release gate is therefore CLEARED.** Registering `ensureCrmSchema()`
in the application is now unblocked *technically* — but still requires the owner's
explicit approval and the remaining owner decisions (see below).

---

## Raw gate output

```
gate target (redacted): 127.0.0.1:55432/crm_gate
allowed as: loopback

PASS  driver.ts exposes exactly three rewrite rules  found 3
PASS  driver.ts rewrites AUTOINCREMENT
PASS  driver.ts rewrites REAL
PASS  driver.ts rewrites datetime('now')
PASS  driver.ts still maps AUTOINCREMENT to a serial key
PASS  driver.ts still maps datetime to a real timestamp
PASS  inline translate() reproduces the driver's rules
PASS  predicate survives translation
PASS  AUTOINCREMENT is gone
PASS  no SQLite datetime() default survives

connected: PostgreSQL 16.15

PASS  CRM DDL executes on PostgreSQL
PASS  CRM DDL is idempotent (runs twice without error)
PASS  all six CRM tables exist
PASS  additive migrations apply (1 column(s))
PASS  additive migrations are idempotent
PASS  the partial unique index exists
PASS  its predicate is a real WHERE clause (not weakened to a full UNIQUE)
PASS  its predicate is exactly status = 'active'
PASS  CRUD: dealer + model + unit insert
PASS  NOT NULL on internal_ref is enforced (SQLSTATE 23502)  23502
PASS  CRUD: read-back returns the written integer price
PASS  derived datetime default became a real timestamp  2026-10-21 11:12:12
PASS  UNIQUE on public_id is enforced (SQLSTATE 23505)  23505
PASS  NOT NULL on public_id is enforced (SQLSTATE 23502)  23502
PASS  foreign keys are enforced (SQLSTATE 23503)  23503
PASS  first active offer inserts
PASS  second ACTIVE offer is refused by the partial index  23505
PASS  a non-active offer still inserts (history accumulates)
PASS  withdrawing the active offer frees the slot for a new active one
PASS  a photo defaults to NOT representative (is_representative = 0)
PASS  explicit promotion makes exactly one representative photo
PASS  archiving a photo clears its representative flag
PASS  activity_events accepts an append (placeholder rewrite works)
PASS  a failed statement leaves no partial row
PASS  the transaction is usable again after the failure (savepoint recovery)
PASS  a write after a savepoint rollback succeeds in the same transaction
PASS  rollback removed the tables the gate created (nothing persisted)

PostgreSQL gate complete.
```

## Cleanup record

After the gate, before deleting anything, all of the following were verified:

- `pg_ctl -m fast stop` returned exit code 0; **no `postgres` processes** remained.
- Port **55432 was free**; no `postmaster.pid` remained (clean shutdown).
- The cleanup path resolved **exactly** to `C:\Users\USER\AppData\Local\pg-gate`,
  outside the repository.
- The folder contained **only** files created for this test (11:03–11:10 that day).

Only then was the folder removed. Post-cleanup: no postgres processes, port free,
folder gone, ~1 GB reclaimed.
