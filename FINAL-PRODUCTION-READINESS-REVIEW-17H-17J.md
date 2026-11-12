# Final Production-Readiness Review — 17H–17J WhatsApp Broker Distribution

Date: 2026-11-12 (review pass)
Scope: broker registration, vehicle requests, and the WhatsApp distribution queue
(17H–17J), plus the Step 1–3 changes, on the uncommitted working tree at
`HEAD == origin/main == 1277ce9`.
No production data was accessed or modified. No migrations, commits, pushes, or
deploys were performed.

## 1. Decision

**NOT READY to apply production migration / deploy as-is.**

The infrastructure layer is solid and verified on real PostgreSQL (9/9), and the
default suite is green (47 files / 744 tests). But this review found **three
critical code defects** that would make the feature non-functional or unsafe in
production, plus several high-severity gaps. They must be closed first:

1. **Approved templates are never actually sent** — `checkBrokerDistribution`
   requires an approved template outside the 24-hour window, but `sendClaimed`
   and `retry-failed` call only `whatsappService.sendText` (free-form). Meta
   rejects (131047) and the message never arrives.
2. **AMBIGUOUS deliveries are resendable through the send endpoint** —
   `POST /:id/send` treats an `AMBIGUOUS` row like a pending one, overwrites its
   status to `QUEUED`, and resends, violating “AMBIGUOUS is never blindly
   resent.”
3. **No opt-in capture exists** — `customers.whatsapp_opt_in` is never set to 1
   anywhere in code (grep-confirmed); every broker is therefore `SKIPPED`. There
   is also no inbound `STOP` handling, so opt-out cannot be recorded.

Additional high-severity items: `retry-failed` bypasses consent/window/template
checks and the claim machinery; broker approval grants a role only when a
`customer_id` already exists (no customer creation/link); `setImmediate`
processing after the response is unreliable on Vercel; and a cold-start DDL race
can break an instance.

## 2. Scope reviewed

- DDL: `src/db/{customer,broker-application,vehicle-request,whatsapp,crm}-ddl.ts`,
  `*-schema.ts`, `src/db/vehicle-request-distributions.ts`.
- Services: `src/services/vehicle-request-distribution.ts`, `src/services/whatsapp.ts`,
  `src/services/charging/scheduler.ts`.
- Routes: `src/routes/vehicle-requests.ts`, `src/routes/whatsapp.ts`,
  `src/routes/cron.ts`, `src/routes/health.ts`, `src/routes/customers.ts`.
- Config/infra: `src/config.ts`, `src/app.ts`, `vercel.json`, `.env.example`,
  `src/lib/storage.ts`, `src/db/target.ts`, `src/db/driver.ts`, `src/db/base.ts`,
  `src/db/pg-driver.ts`.
- Tests: `src/tests/postgres/whatsapp-postgres.pgtest.ts`,
  `src/tests/distribution-recovery.test.ts`, `src/tests/vehicle-request-distribution.test.ts`,
  `src/tests/production-storage-guard.test.ts`, `src/tests/charging-cron-switch.test.ts`.
- Reports: `VERCEL-PRODUCTION-READINESS-AUDIT-REPORT.md`, `STEP-3-POSTGRES-VERIFICATION-REPORT.md`,
  `PHASE-17J.3`, `PHASE-17J-GAP-CLOSURE`, `PHASE-17H.2`.

## 3. Additive production DDL

### 3.1 Tables created

| Table | Key columns / constraints |
|---|---|
| `broker_applications` | `id SERIAL PK`, `public_id TEXT NOT NULL UNIQUE`, `phone TEXT NOT NULL`, `customer_id INTEGER FK→customers(id)` (nullable), `registration_step TEXT NOT NULL DEFAULT 'started'`, `status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL'`, `source_phone_number_id TEXT`, `conversation_id INTEGER` (soft ref), timestamps. Indexes: `status`, `phone`. |
| `customer_roles` | `id SERIAL PK`, `customer_id INTEGER NOT NULL FK→customers(id)`, `role TEXT NOT NULL`, `granted_by TEXT`, `granted_at TEXT NOT NULL DEFAULT now`, `UNIQUE (customer_id, role)`. Indexes: `customer`, `role`. |
| `vehicle_requests` | `id SERIAL PK`, `public_id TEXT NOT NULL UNIQUE`, make/model NOT NULL, optional spec fields, `status TEXT NOT NULL DEFAULT 'DRAFT'`, `whatsapp_number_id INTEGER FK→employee_whatsapp_numbers(id)` (nullable), `whatsapp_template_name TEXT`, `whatsapp_template_language TEXT`, `created_by`, `archived_at`, timestamps. Indexes: `status`, `(make,model)`. |
| `vehicle_request_brokers` | `id SERIAL PK`, `request_id INTEGER NOT NULL FK→vehicle_requests(id)`, `broker_customer_id INTEGER NOT NULL FK→customers(id)`, `created_at`, `UNIQUE (request_id, broker_customer_id)`. Indexes on both FKs. |
| `vehicle_request_distributions` | `id SERIAL PK`, `request_id INTEGER NOT NULL FK→vehicle_requests(id)`, `broker_customer_id INTEGER NOT NULL FK→customers(id)`, `phone_number_id TEXT NOT NULL`, `wamid TEXT`, `status TEXT NOT NULL DEFAULT 'PENDING'`, `error_message`, `skip_reason`, `retry_count INTEGER NOT NULL DEFAULT 0`, `next_retry_at`, `claimed_by`, `claimed_at`, `lease_expires_at`, timestamps (sent/delivered/read/failed), `UNIQUE (request_id, broker_customer_id)`. Indexes: `(request_id,status)`, `wamid`. |
| `whatsapp_templates` | `id SERIAL PK`, `name TEXT NOT NULL`, `language TEXT NOT NULL DEFAULT 'en'`, `status TEXT NOT NULL DEFAULT 'PENDING'`, `parameter_count INTEGER NOT NULL DEFAULT 0`, timestamps, `UNIQUE (name, language)`. |

### 3.2 Columns added to existing tables

- `customers`: `whatsapp_opt_in INTEGER NOT NULL DEFAULT 0`, `whatsapp_opt_in_at TEXT`,
  `whatsapp_opt_in_source TEXT`, `whatsapp_opt_out_at TEXT` (new in 17H–17J).
  (Earlier customer-foundation columns — `source_type`, `source_review_status`,
  `showroom_help_*`, `name_key`, etc. — were applied in the earlier authorized
  migration; `CUSTOMER_ADDITIONS` re-applies all of them idempotently.)
- `whatsapp_messages` (already applied): `phone_number_id`, `employee_id`,
  `conversation_id`.
- `whatsapp_conversations` (already applied): `handling_mode`, `handling_changed_by`,
  `handling_changed_at`.

No columns are added to `vehicle_requests`, `broker_applications`, or
`whatsapp_templates` beyond their initial `CREATE TABLE`.

### 3.3 Foreign keys and defaults

- All FKs are `INTEGER` matching the existing `SERIAL`/`INTEGER` keys (`customers.id`,
  `employee_whatsapp_numbers.id`, `vehicle_requests.id`). Defaults are `TEXT` timestamps
  rendered as `to_char(now(), 'YYYY-MM-DD HH24:MI:SS')` in PG and `datetime('now')` in
  SQLite. `currency` defaults to `'RWF'`; `status` defaults to `PENDING`/`DRAFT`.
- No `ON DELETE`/`ON UPDATE` clauses (intentional; soft-archive pattern).

### 3.4 Migration ordering (after F1 fix)

`src/app.ts` calls, in order:

`ensureCrmSchema()` → `ensureCustomerSchema()` → `ensureEmployeeSchema()` →
`ensureWorkSchema()` → `ensureWhatsAppSchema()` → `ensureBrokerApplicationSchema()` →
`ensureVehicleRequestSchema()`.

`crm-schema.ts` now queues the customer schema **before** its own DDL
(F1 fix), so a fresh database boots. Verified: fresh empty DB, app order, 9/9 pass.

### 3.5 PG translation (`engineSql`)

Only three rewrites: `INTEGER PRIMARY KEY AUTOINCREMENT → SERIAL PRIMARY KEY`,
`DEFAULT (datetime('now')) → DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')`,
`REAL → DOUBLE PRECISION`. All DDL in the 17H–17J set uses the exact patterns, so
translation is complete. Verified on PG 16.15.

## 4. Compatibility with existing production schema/data

- All changes are additive: `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`,
  and guarded `ALTER TABLE ADD COLUMN`. No existing table is renamed, re-typed, or
  dropped; `cars`, `leads`, `customers` (base), `whatsapp_*`, `employee_whatsapp_numbers`
  are untouched in shape.
- New FKs target existing `customers`/`employee_whatsapp_numbers`/`vehicle_requests` rows;
  production has all three from the earlier authorized migration.
- `customers.whatsapp_opt_in INTEGER NOT NULL DEFAULT 0` is safe on existing rows.
- **Unverified:** the exact storage type of `customers.id` in production (this review
  could not query production). If it were `bigint`, the new `INTEGER` FKs would fail
  at apply time. The DDL and all prior code use `SERIAL`/`INTEGER`, and the prior
  migration applied the same `CUSTOMER_DDL`, so `integer` is expected — but this
  cannot be confirmed without a read-only production query (owner-gated).

## 5. Repeatability, recovery, rollback

- Idempotent: `CREATE … IF NOT EXISTS` and per-column `information_schema` guards.
- Re-running the DDL after data exists is a no-op (verified on PG).
- Each schema module’s `sql.exec` (multi-statement) runs in one implicit PG
  transaction, so a failure inside one module rolls that module back; modules are
  separate calls, so an earlier module can remain applied. Safe to re-run.
- **Cold-start race (unverified on Vercel):** the check-then-`ALTER` in
  `CUSTOMER_ADDITIONS` / `VEHICLE_REQUEST_ADDITIONS` is not atomic. Two instances
  booting together can both see a missing column and both `ALTER`, causing
  “column already exists” and a rejected init chain on one instance. Pre-applying
  the DDL before deploy (owner-gated) makes the additions no-ops and removes this.
- **Rollback:** no down-migrations. Rollback = drop the six new tables and the four
  `customers.whatsapp_opt_in*` columns (data loss for the feature only). Take a
  Supabase backup/PITR snapshot before applying. Existing tables are unaffected.

## 6. Required production environment variables

| Variable | Required? | Behaviour if missing |
|---|---|---|
| `DATABASE_URL` (+ `VERCEL`) or `DB_ENGINE=postgres` + `SUPABASE_DB_URL` | Yes | App refuses to start (target policy). |
| `SESSION_SECRET` | Yes (prod) | `createApp` throws. |
| `ADMIN_PASSWORD` | Yes (prod) | `createApp` throws. |
| `CRON_SECRET` | Yes (prod) | Cron routes return 401; Vercel cron silently fails. |
| `WA_ACCESS_TOKEN` | Yes for sending | `sendText` throws “WhatsApp not configured”. |
| `WA_VERIFY_TOKEN` | Yes for webhook | `handleVerification` returns null → 403. |
| `WA_APP_SECRET` | Yes for webhook (prod) | Webhook POST returns 500 (fail-closed). |
| `WA_PHONE_NUMBER_ID` | Fallback only | `isConfigured()` reports false even with DB-registered numbers; status misreports. |
| `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` | Yes for uploads | Uploads refused in production; health reports `missing`. |
| `SITE_URL` | Recommended | Defaults to `https://www.derrickmotors.rw`. |
| `CHARGING_ENABLED` / `DISCOVERY_ENABLED` | Optional (default false) | Cron skips. |
| `GEMINI_API_KEY` / `OPENAI_API_KEY` | For AI replies | Broker registration intercept still works; AI replies fail. |
| `DB_ENGINE` | Not on Vercel | Vercel sets `VERCEL`; auto-selects Postgres. |

## 7. Vercel cron configuration and authentication

- `vercel.json` schedules: `/api/cron/charging` at `0 1 * * *`, `/api/cron/discovery`
  at `0 2 * * *`, `/api/cron/whatsapp-distribution` at `*/10 * * * *`.
- `maxDuration: 60` for `api/index.js`; `includeFiles: public/**`.
- Auth: `isAuthorized` compares the `Authorization: Bearer <secret>` (or `?secret=`)
  to `CRON_SECRET`; fails closed in production when unset. Vercel sends the Bearer
  automatically only when `CRON_SECRET` exists.
- **Plan requirement:** `*/10` needs Vercel Pro (Hobby allows only daily crons).
  If the project stays on Hobby, distribution recovery never runs automatically.
- **Reliability caveat:** the send endpoint finishes with `setImmediate(...)`, and
  Vercel may freeze the function after the response, so in-request processing is
  not guaranteed; the cron is the real delivery path.

## 8. WhatsApp webhook, multi-number routing, token access, signature verification

- Callback URL: `https://www.derrickmotors.rw/api/whatsapp/webhook`.
- Subscriptions required: `messages` and `message_status`.
- `GET /webhook`: Meta verification via `hub.verify_token === WA_VERIFY_TOKEN`.
- `POST /webhook`: signature enforced when `WA_APP_SECRET` is set; raw bytes
  captured by `express.json({ verify })`; HMAC-SHA256 compared with
  `timingSafeEqual`. In production, missing secret → 500 (fail-closed).
- Multi-number: `metadata.phone_number_id` → `employeeWhatsAppNumbers.getByPhoneNumberId`;
  replies are sent from the same number (`sendText(from, reply, phoneNumberId)`).
- Token access: a single `WA_ACCESS_TOKEN` is used for all numbers. For multiple
  WABAs this must be a System User token with access to every WABA; per-number
  tokens are not supported (`waba_id` is stored but unused).
- Inbound messages are deduplicated by `wamid`; status updates are reconciled
  once per payload at route level (C2 fixed).
- **Freeze caveat:** processing happens after the 200 response, so on Vercel a
  cold/frozen function can drop an inbound message or a broker-registration step.
  Meta will not retry (200 already returned).

## 9. Storage persistence and charging feature flag

- Step 2A: production uploads are refused when storage is unconfigured (no
  `/tmp` fallback); health reports `missing`/`storagePersistent`. Verified by
  `production-storage-guard.test.ts` (8 tests).
- Step 2B: `config.charging.enabled` is a live getter; `runCatalogSync()` returns
  early when disabled; cron returns `{ ok, skipped: true, reason }`; manual admin
  sync is unaffected. Verified by `charging-cron-switch.test.ts` (7 tests).

## 10. Security, privacy, concurrency, data-integrity risks

### 10.1 Defects found in this review

| # | Severity | Defect | Location |
|---|---|---|---|
| 1 | Critical | Approved templates are checked but never sent; free-form is always used. | `src/services/vehicle-request-distribution.ts:74`; `src/routes/vehicle-requests.ts:190` |
| 2 | Critical | `AMBIGUOUS` rows are reset to `QUEUED` and resent by the send endpoint. | `src/routes/vehicle-requests.ts:138-159` |
| 3 | Critical | No code sets `whatsapp_opt_in = 1` (or records opt-out / STOP). | none — schema only |
| 4 | High | `retry-failed` bypasses consent/window/template checks and claim machinery; sends free-form “Retry: …”. | `src/routes/vehicle-requests.ts:171-200` |
| 5 | High | `retry-failed` retries permanently-failed rows, detached brokers, and cancelled requests; no cap. | same |
| 6 | High | Broker approval grants `BROKER` role only if `customer_id` exists; no customer creation/link. | `src/routes/whatsapp.ts:159-162` |
| 7 | High | In-request processing via `setImmediate` is unreliable on Vercel; delivery can stall until cron. | `src/routes/vehicle-requests.ts:164-166` |
| 8 | High | Cold-start DDL race on `ALTER TABLE ADD COLUMN` (check-then-alter). | `src/db/customer-schema.ts:34-42`; `src/db/vehicle-request-schema.ts:18-24` |
| 9 | High | Inbound `STOP`/opt-out is not handled (Meta policy). | none |
| 10 | Medium | `handleStatusUpdates` can downgrade `DELIVERED`/`READ` on a late `failed`/`read`. | `src/services/whatsapp.ts:123-125` |
| 11 | Medium | `upsertPending` race → duplicate insert → 500 on double-click send. | `src/db/vehicle-request-distributions.ts:74-81` |
| 12 | Medium | `setBrokers` is not transactional and not de-duplicated. | `src/db/vehicle-requests.ts:99-105` |
| 13 | Medium | Send endpoint resets a `PROCESSING` row to `QUEUED`. | `src/routes/vehicle-requests.ts:158` |
| 14 | Medium | 24-hour window uses `new Date('YYYY-MM-DD HH:MM:SS')` (local-time parsing). | `src/services/vehicle-request-distribution.ts:49` |
| 15 | Medium | Window check uses inbound messages to any number. | same |
| 16 | Medium | `isConfigured()` requires `WA_PHONE_NUMBER_ID` for multi-number deployments. | `src/services/whatsapp.ts:20-28` |
| 17 | Medium | `whatsapp_templates` approval is manual and not Meta-verified. | `src/routes/whatsapp.ts:181-205` |
| 18 | Medium | Health reports `ok` even if schema init failed. | `src/routes/health.ts` |
| 19 | Medium | `dealers` vs `customer_roles` identity split; approved brokers can re-register. | `src/db/broker-applications.ts:64-66`; webhook `dealers` check |
| 20 | Low | Status transitions on `broker_applications` are not guarded (re-approve/reject). | `src/routes/whatsapp.ts:149-172` |
| 21 | Low | `broker_applications.conversation_id` is a soft reference (no FK). | DDL |
| 22 | Low | `handleStatusUpdates` 'failed' unconditionally allowed. | `src/services/whatsapp.ts` |
| 23 | Low | No `ON DELETE` on FKs (acceptable with soft archive). | DDL |
| 24 | Low | Distribution message body is not persisted (audit gap). | `vehicle_request_distributions` |
| 25 | Low | Stale docs: `POSTGRES-VERIFICATION.md`, `.env.example`, `customer-schema.ts` comment. | docs |

### 10.2 Concurrency assessment

- Atomic claim is correct: single conditional `UPDATE … WHERE id=? AND status IN ('QUEUED','FAILED') AND (claimed_by IS NULL OR lease_expires_at IS NULL OR lease_expires_at < ?)`. Verified on PG: exactly one of two concurrent workers wins.
- Lease recovery is correct: `recoverStale` requeues only `PROCESSING` rows with an expired lease; a live lease is left alone (verified).
- AMBIGUOUS is never touched by recovery or cron (verified).
- Risk remains: a worker whose network call exceeds the 60 s lease could overlap with a recovered worker — but the AMBIGUOUS marker is set before the network call, and recovery only requeues `PROCESSING`, so the overlap window is the gap between claim and the AMBIGUOUS update. Low probability; mitigate by shortening the lease or adding an `AbortController` timeout to `sendText`.
- `claim` permits `FAILED` rows, so the send endpoint retries permanent failures on re-send (combine with defect 4/5).

### 10.3 Privacy

- Brokers never see each other’s contacts or offers; messages are individual.
- Admin-only routes for broker applications, templates, ambiguous review, and
  distributions (employees receive 403 on `/api/vehicle-requests`).
- Broker phone numbers are returned only to the owner in ambiguous review.
- Webhook signature prevents forged inbound messages.
- Secrets stay server-side; health exposes only booleans.

## 11. Verification status

### Verified locally
- `npm run typecheck`: 0 errors.
- `npm run build`: success.
- `npm test`: **47 files / 744 tests passed** (incl. 8 storage-guard + 7 charging-switch + 15 distribution tests).
- F1 fix applied and verified on a fresh PG instance (see below).
- New regression tests added and green: `production-storage-guard.test.ts` (8), `charging-cron-switch.test.ts` (7).
- `scraped-sites.test.ts` flake fixed (distinct `lastSeenAt`).
- Code review: webhook signature (raw-body HMAC, timing-safe, fail-closed in prod), multi-number routing, storage guard, charging master switch, DDL translation, concurrency SQL, AMBIGUOUS resolution semantics.

### Verified against real PostgreSQL
- Engine: **PostgreSQL 16.15** (Visual C++ build 1944, 64-bit), service `postgresql-x64-16`,
  port 5432, loopback. Installed via verified-hash download + unattended flags (winget 403
  reported). Disposable `derrick_gate` role/database dropped after each run.
- `npm run test:postgres`: **9/9 passed** (~3.4–4.7 s), fresh empty database, application’s
  real boot order (after F1 fix).
- Verified: translated DDL executes in app order; all 9 tables present; additive columns
  present; idempotent re-run after data; `UNIQUE (customer_id, role)` enforced (23505);
  FKs enforced (23503); concurrent claim exactly-once; live lease left alone, expired
  recovered; `AMBIGUOUS` settled only by explicit decision or receipt and not
  overwriteable; transaction rollback.
- F1 (fresh-DB boot failure) fixed in `src/db/crm-schema.ts` and re-verified.

### Verified on live production
- No 17H–17J code or DDL is live: production runs `1277ce9` (pre-17H); all feature work is
  uncommitted. This review did not access production data (per instruction).
- From the earlier read-only audit (unauthenticated public GETs only): `GET /api/health` 200,
  `GET /api/whatsapp/webhook` (no token) 403, static assets CDN HIT, `/admin` 200, baseline
  schema lacks the new tables/columns (audit C1). Nothing in 17H–17J has been exercised live.

### Not yet verified
- Live Meta delivery (`sendText` to Meta) — never performed (no real messages sent).
- Live webhook delivery from Meta (signature, multi-number routing, status updates).
- Template send payload (Meta template API) — not implemented, so cannot be verified.
- Opt-in/opt-out capture flow — not implemented.
- Production schema type compatibility (`customers.id` integer vs bigint) — no production access.
- Cold-start DDL race on Vercel; `setImmediate` processing on Vercel; 10-minute cron
  execution and plan limits.
- Storage uploads against production buckets; charging cron on Vercel.
- Admin UI end-to-end for ambiguous resolution and template management.
- Database backup/rollback drill; multi-WABA token access.
- Performance/latency of cold-start DDL.

## 12. Blockers before production migration

1. **B1** — Implement real template sending (`sendTemplate` with template name/language/
   parameters) and use it outside the 24-hour window; store parameters.
2. **B2** — Make the send endpoint skip `AMBIGUOUS` rows (resolve only via admin or receipt).
3. **B3** — Implement explicit opt-in capture and inbound `STOP` opt-out handling.
4. **B4** — Rework `retry-failed` to re-run consent/window/template checks and use the
   claim machinery, or remove it and rely on cron.
5. **B5** — Make broker approval create or link a customer record (or ship a documented
   manual linking step + UI).
6. **B6** — Apply the additive DDL to production (owner-gated; now pre-verified on PG 16.15)
   before deploy, to avoid the cold-start DDL race.
7. **B7** — Confirm Vercel plan (Pro) for the 10-minute distribution cron, or change schedule.
8. **B8** — Set production env vars: `CRON_SECRET`, `WA_APP_SECRET`, `WA_ACCESS_TOKEN`,
   `WA_VERIFY_TOKEN`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`,
   `SESSION_SECRET`, `ADMIN_PASSWORD`.
9. **B9** — Mitigate cold-start DDL race (covered by B6) and add an atomic
   check-then-`ALTER`.
10. **B10** — Live Meta verification with a safe test number after deploy.
11. **B11** — Refresh stale docs (`.env.example`, `POSTGRES-VERIFICATION.md`,
    `customer-schema.ts` comment) and the prior `FINAL-WHATSAPP-RELEASE-GATE-REPORT.md`
    (superseded by this report).

## 13. Recommendation

Close B1–B5 (code) and B8 (configuration) first, then B6 (DDL apply) and B10 (live
verification). The DDL itself is safe and verified; the code paths that use it are not
yet production-safe. No commit, push, deploy, or production write should happen until
the owner approves.

---
Supersedes `FINAL-WHATSAPP-RELEASE-GATE-REPORT.md` (stale: claimed ambiguous admin
review and Meta template sync were “not implemented” at that time; both partially
exist now, but the defects in §10.1 remain).
