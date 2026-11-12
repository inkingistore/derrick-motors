# Step 3 — PostgreSQL Verification Report

Date: 2026-11-11
Result: **9 / 9 verification tests passed** against a real PostgreSQL server.
One ordering defect found (**F1**) and **fixed**, then re-verified on a fresh
database using the application's real boot order.

No production database, production credentials, `.env`, commit, push or deploy
was touched.

---

## Environment

| Item | Value |
|---|---|
| Server | **PostgreSQL 16.15**, compiled by Visual C++ build 1944, 64-bit |
| OS | Windows 11 Pro, AMD64 |
| Service | `postgresql-x64-16`, running, port 5432 (loopback) |
| Install | winget package `PostgreSQL.PostgreSQL.16` 16.15-5; winget's download was refused with HTTP 403, so the identical installer was fetched with a browser user agent and its **SHA-256 verified** (`4065dbc5…b929`) before execution |
| Components | `server,commandlinetools` (pgAdmin and StackBuilder excluded) |
| Test database | `derrick_gate`, owned by role `derrick_gate`, loopback only, random password generated in-process and never written to disk |
| Cleanup | database and role dropped after the run; installer deleted. PostgreSQL itself remains installed for future verification |

`TEST_DATABASE_URL` existed only inside the test shell process. The suite's
config refuses Supabase and any non-loopback host not explicitly allowlisted.

---

## Results

Command: `npm run test:postgres -- --reporter=verbose`

```
✓ translated DDL on PostgreSQL
    created the additive columns the production deployment is missing
    is idempotent, including after data exists
    enforces the broker-role uniqueness in the database itself
✓ distribution queue on PostgreSQL
    creates one row per request+broker, idempotently
    claims a queued row exactly once under two concurrent workers
    leaves a live lease alone and recovers an expired one
    enforces foreign keys
    settles AMBIGUOUS only by an explicit decision or a real receipt
    rolls back a transaction completely

Test Files  1 passed (1)
Tests       9 passed (9)
Duration    3.54s
```

What each proves on real PostgreSQL:

| Area | Evidence |
|---|---|
| Translated DDL | All 17H–17J tables created from the SQLite-flavoured source via `engineSql()` |
| Additive columns | `customers.whatsapp_opt_in*` and `vehicle_request_distributions` lease/retry fields exist |
| Idempotent migrations | Real DDL re-executed twice after data exists; data intact |
| UNIQUE constraint | Direct duplicate insert into `customer_roles` rejected with SQLSTATE `23505` |
| Foreign keys | Orphan distribution insert rejected with SQLSTATE `23503` |
| Concurrent claim | Two workers race one `QUEUED` row; exactly one wins, row ends `PROCESSING` with one owner |
| Lease recovery | Live lease untouched; expired lease returns to `QUEUED` with claim fields cleared |
| AMBIGUOUS settlement | `sent` decision settles once and a second decision is refused; a delivery receipt also settles it; `READ` follows `DELIVERED` |
| Rollback | A thrown transaction leaves no customer row behind |

---

## Finding F1 — fresh PostgreSQL boot fails on migration order (FIXED)

**Symptom** (first run, using the application's own order):

```
FAIL src/tests/postgres/whatsapp-postgres.pgtest.ts
error: relation "customers" does not exist
  ❯ src/db/crm-schema.ts:24   (PARTNERSHIP_DDL)
  ❯ src/tests/postgres/whatsapp-postgres.pgtest.ts:87  (await sql.all('SELECT 1'))
```

**Root cause.** `PARTNERSHIP_DDL` and `FINANCE_DDL` declare
`REFERENCES customers(id)`. PostgreSQL validates a foreign-key target when the
table is created. `src/db/crm-schema.ts` self-registers at import
(`ensureCrmSchema()` at the bottom), and `src/app.ts` imports it (line 28) before
`customer-schema` (line 29), so the CRM init task is always queued first. SQLite
accepts a foreign key to a table that does not exist yet, which is why local
development and the SQLite test suite never exposed this.

**Impact.** Existing production is unaffected — `customers` already exists there.
Any **fresh** PostgreSQL database (new environment, disaster recovery, or a
blank verification database) fails during boot before any table is usable.

**Fix applied.** The dependency is now declared where it belongs, in
`src/db/crm-schema.ts`:

```ts
import { ensureCustomerSchema } from './customer-schema';
// ...
ensureCustomerSchema(); // queues the FK target first
ensureCrmSchema();
```

This guarantees the order regardless of import order, is a no-op on SQLite and on
an existing database, and needs no data migration.

**Proof.** The verification suite was restored to `createApp()`'s real order
(`crm` → `customer` → `employee` → `work` → `whatsapp` → `broker-application` →
`vehicle-request`), the disposable database was dropped and recreated empty, and
the suite ran again:

```
Test Files  1 passed (1)
Tests       9 passed (9)
Duration    4.70s
```

No `relation "customers" does not exist`. The full SQLite suite also stayed
green: **47 files / 744 tests passed**, build clean.

---

## Files touched in this step

- `src/db/crm-schema.ts` — F1 fix: queue the customer schema before CRM DDL
- `src/tests/postgres/whatsapp-postgres.pgtest.ts` — verification suite (uncommitted)
- `vitest.postgres.config.ts` — disposable-target guard (uncommitted)
- `docs/POSTGRES-VERIFICATION.md` — exact setup instructions (uncommitted)
- `package.json` — `test:postgres` script

Apart from the F1 fix, no application source changed. Typecheck clean. The
default suite remains 47 files / 744 tests passing.

## Next gates

1. Apply the additive 17H–17J DDL to production (owner-gated).
2. Commit → push → deploy (owner-gated).
