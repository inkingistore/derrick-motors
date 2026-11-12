# Step 2 & Step 3 — Implementation Report

Date: 2026-11-11
Scope: the two fixes explicitly authorized after the Vercel audit (C8, C7), plus
the PostgreSQL verification preparation for C1/C6. No commit, push, deploy, live
Meta call, or production write was performed.

---

## Step 2A — production uploads require persistent storage (C8)

**Defect.** `storeUpload()` wrote to the local disk whenever Supabase Storage was
unconfigured, and on a write failure silently redirected to `/tmp`. On a
serverless host that "succeeds" into storage that is erased on the next cold
start, so the stored `/images/...` reference 404s forever.

**Change.**

| File | Change |
|---|---|
| `src/lib/storage.ts` | Added `isProductionRuntime()` (reads `NODE_ENV` live, case/whitespace tolerant). `storeUpload()` now throws an actionable error when `NODE_ENV=production` and `storageConfigured()` is false, before any write. Removed the `/tmp` write fallback; a local write failure now throws `Failed to store image: …`. |
| `src/routes/health.ts` | `storage` reports `'missing'` in production when unconfigured (was `'local'`); added `storagePersistent` boolean so monitoring can see the real state. Local/dev reporting unchanged. |
| `src/routes/admin-auth.ts` | Unchanged — its existing `catch` already returns the thrown message as a `500`, so the operator sees exactly what to set. Verified by test. |

**Preserved behavior.** Local development still writes to `UPLOAD_DIR` and
returns `/images/cars/<name>`; with Supabase configured, production uploads are
unchanged.

**Tests** — `src/tests/production-storage-guard.test.ts` (8):
refusal for public and private purposes, no bytes written, the clear `500`
through `POST /api/admin/upload`, dev write preserved, health `missing` /
`local` + `storagePersistent`, and `isProductionRuntime()` edge cases.

---

## Step 2B — `CHARGING_ENABLED` is the master switch (C7)

**Defect.** The switch gated only the in-process scheduler.
`GET /api/cron/charging` ran the full provider sync whenever credentials
existed, regardless of the documented master switch.

**Change.**

| File | Change |
|---|---|
| `src/config.ts` | `charging.enabled` is now a getter over `process.env.CHARGING_ENABLED`, so the switch is read live (testable per case) instead of frozen at import. Semantics unchanged: only the exact value `true`, case-insensitive, enables. |
| `src/services/charging/scheduler.ts` | `runCatalogSync()` returns early when disabled. This covers **every** automatic caller, including any future one. |
| `src/routes/cron.ts` | `/api/cron/charging` returns `{ ok: true, skipped: true, reason: 'CHARGING_ENABLED is not set' }` with no provider work. Authentication still runs first. |

**Preserved behavior.** With `CHARGING_ENABLED=true` the cron response and sync
are exactly as before. `POST /api/charging/sync` (admin manual) calls
`syncProvider` directly and is deliberately unaffected — a human pressing the
button is not automatic work.

**Tests** — `src/tests/charging-cron-switch.test.ts` (7): missing, explicit
`false`, enabled (asserts the exact provider call), `TRUE`, unauthorized call
still `401`, and direct `runCatalogSync` gated/ungated. Provider and sync layers
are mocked: no network, no credentials, no writes.

---

## Verification

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm run build` | clean |
| `npm test` | **47 files / 744 tests passed** (was 45 / 729) |

### One unrelated pre-existing flake fixed

`src/tests/scraped-sites.test.ts` ("keeps a separate row for a second website,
most recent first") failed once under full-suite load. Cause: two `remember()`
calls sharing a millisecond make `lastSeenAt` tie, and the assertion expected
the older host first — the opposite of the test's own name and of `all()`'s
documented ordering. It passed 5/5 in isolation. Fixed by forcing a distinct
timestamp and asserting the actual contract (`dealer.example.rw` first). Test
only; no production code touched.

---

## Step 3 — PostgreSQL verification (C1/C6)

### Blocker

No disposable PostgreSQL exists on this machine, checked directly:

- `psql`, `pg_ctl`, `pg_isready`, `initdb`, `postgres` — not on `PATH`
- `docker` — not installed
- no WSL distribution
- no `*postgres*` Windows service or install directory
- `winget` 1.29.380 **is** available

Installing system software was not done without owner approval, and SQLite or
pg-mem would not prove what this step exists to prove (real `UNIQUE`/FK
enforcement, row-lock serialization, lease recovery, translated DDL).

### Prepared so the run is one command once a server exists

| File | Purpose |
|---|---|
| `src/tests/postgres/whatsapp-postgres.pgtest.ts` | Integration suite against the **real** repository code: app-order DDL, idempotent re-apply with data present, additive columns (`whatsapp_opt_in*`, lease/retry), `23505`/`23503` enforcement, two concurrent workers claiming one row (exactly one wins), live vs expired lease, AMBIGUOUS settlement rules, full transaction rollback. Cleans up its rows; leaves the schema. |
| `vitest.postgres.config.ts` | Requires `TEST_DATABASE_URL`, sets `DB_ENGINE=postgres`, blanks every other DB/storage/AI variable, and **refuses** Supabase hosts or any non-loopback host not explicitly named in `PG_GATE_ALLOW_HOST`. Reads the URL from the shell, never `.env`. |
| `docs/POSTGRES-VERIFICATION.md` | Exact, copy-pasteable PowerShell for a throwaway cluster via winget (port 55432, temp data dir) or Docker, including start, create, run, stop and removal. |
| `package.json` | Added `test:postgres`. |

The default `npm test` cannot collect the suite (`.pgtest.ts`), and blanks every
database URL, so it can never reach a server. Running `npm run test:postgres`
without the variable now fails immediately with the setup instruction — verified.

**Not run yet.** The suite is typechecked and wired, but it has never executed
against a live server, so it is not evidence until a disposable instance exists.

---

## Remaining owner gates

1. Provide/approve a disposable PostgreSQL → run `npm run test:postgres` →
   report the result.
2. Apply the additive 17H–17J DDL to production (explicit pre-application
   preferred over first-boot auto-apply).
3. Approve commit → push → deploy (HEAD is still `1277ce9`, pre-17H).
4. Meta-side configuration: app, callback URL
   `https://www.derrickmotors.rw/api/whatsapp/webhook`, matching
   `WA_VERIFY_TOKEN`, subscriptions `messages` + `message_status`,
   `WA_APP_SECRET`.
