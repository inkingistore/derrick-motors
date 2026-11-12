# VERCEL PRODUCTION-READINESS AUDIT — DERRICK MOTORS

Date: 2026-11-11 · Method: full read-only repository audit + live read-only GET checks of
https://www.derrickmotors.rw · No code changes, no commits, no pushes, no production writes.

## Verdict

**The deployed application is already production-ready on Vercel and is live and healthy.**
The core serverless migration (Postgres/Supabase, Supabase Storage, stateless sessions,
Vercel Cron, security hardening, SEO) is implemented, verified live, and covered by 709
passing tests. The remaining work is:

1. closing defects in the **uncommitted** Phase 17H–17J WhatsApp/broker/distribution work
   before it can be committed and deployed (it is *not* deployed today — production runs
   the pushed `1277ce9`),
2. applying that feature's additive DDL to production (owner-gated),
3. repository/deployment hygiene (dead legacy files, stale docs, one npm audit advisory).

Severity legend: **CRITICAL / HIGH / MEDIUM / LOW / READY**.

---

## A. CURRENT ARCHITECTURE

```
Vercel (framework: null)
├── api/index.js ────────── serverless entry: module.exports = require('../dist/index.js').default
│   └── dist/index.js ───── tsc build of src/ (npm run build), single Express app
│       ├── no app.listen / no schedulers on Vercel (require.main !== module)
│       ├── stateless HMAC session cookie (admin_session) — no server-side store
│       ├── Supabase PostgreSQL via pg Pool (max 5, transaction pooler URL)
│       ├── Supabase Storage for images (public cars/hero, private offers)
│       └── catch-all: vercel.json rewrite /(.*) → /api/index
├── public/ ─────────────── static site (HTML/CSS/JS, admin SPA) — served & CDN-cached
├── vercel.json crons ────── /api/cron/charging (01:00 UTC daily), /api/cron/discovery (02:00 UTC daily)
└── .env (Vercel) ────────── secrets, never in git

Local development
├── tsx watch src/index.ts (long-lived: app.listen + in-process schedulers)
└── SQLite data/db.sqlite + local-disk uploads + JSON one-time import (data/*.json)

Legacy remnants (NOT used by the Vercel deploy): server.js (old CommonJS app — broken,
requires ./src/ai-agent etc. which no longer exist), Procfile (web: node server.js),
render.yaml (old Render disk/DATA_DIR blueprint).
```

Key modules: `src/app.ts` (Express assembly, security headers, CORS allowlist, raw-body
preservation for the Meta webhook signature), `src/db/target.ts` (engine-selection policy
with the production-contact guard), `src/db/driver.ts` (SQLite/Postgres, one SQLite-flavour
DDL translated by `engineSql()`), `src/lib/storage.ts` (Supabase Storage), 
`src/middleware/stateless-session.ts` (signed cookies), `src/lib/rate-limit.ts`
(DB-backed counters), `src/services/charging/*` + `src/services/discovery/*` (sync engines),
`src/services/whatsapp.ts` (Meta Cloud API).

Data model: `cars`/`leads`/`scrape_history` are JSON-document rows; `settings` is k/v;
`rate_limits`; charging (8 tables); discovery; CRM/customer/employee/work/finance; WhatsApp
(conversations, messages, notes, employee numbers, templates); broker applications; vehicle
requests + broker assignments + distributions. All DDL is additive `CREATE TABLE IF NOT
EXISTS` + additive column additions, shared between SQLite and Postgres.

## B. WHAT ALREADY WORKS (verified live, read-only)

| Check | Result |
|---|---|
| `GET /` | 200, Vercel CDN **HIT** |
| `GET /css/style.css` | 200, CDN **HIT** (static serving works) |
| `GET /api/health` | 200 |
| `GET /admin` | 200, CDN HIT |
| `GET /robots.txt`, `GET /sitemap.xml` | 200 (generated, canonical www host) |
| `GET /charging` (dynamic route) | 200 via function |
| `GET /nonexistent-page-xyz` | proper branded 404 |
| `GET /api/whatsapp/webhook` (no token) | 403 — route deployed and guarded |
| `npm run typecheck` | PASS |
| `npm run build` (tsc → dist/) | PASS |
| `npm test` (vitest) | **43 files / 709 tests PASS** |
| `npm ls` (lockfile consistency) | OK |
| `.env` ever committed to git | Never (verified against full history) |

Serverless compatibility already implemented and proven:
- `api/index.js` exports the app; `app.listen` and both schedulers only run when
  `require.main === module` (long-lived/local). Timers are also `unref()`'d.
- Sessions are stateless signed cookies — survive cold starts, no FileStore.
- DB rate limiting lives in Postgres (`rate_limits` upsert) — shared across instances.
- Uploads: multer **memoryStorage** + sharp resize → Supabase Storage; no disk writes in
  the request path. The `/tmp` fallback only exists for unconfigured environments.
- `engineSql()` translates the single SQLite-flavour schema to Postgres (SERIAL, 
  `to_char(now(),...)`, DOUBLE PRECISION) — engines cannot drift.
- Engine selection guard (`src/db/target.ts`): a stray `SUPABASE_DB_URL` in a local
  checkout refuses to start instead of silently reaching production.
- Cron auth: `CRON_SECRET` checked as Bearer token; dev without secret stays local-only.
- WhatsApp webhook: raw body preserved via `express.json({ verify })`, HMAC-SHA256
  `X-Hub-Signature-256` with timing-safe compare, **fail-closed in production** when
  `WA_APP_SECRET` is missing; inbound dedupe by `wamid`.

## C. VERCEL BLOCKERS (per concern, classified)

| # | Concern | Severity | Detail |
|---|---|---|---|
| C1 | Missing production DDL for uncommitted feature | **CRITICAL** (blocks deploying 17H–17J, not the live site) | Production Postgres lacks `broker_applications`, `customer_roles`, `vehicle_requests`, `vehicle_request_brokers`, `vehicle_request_distributions`, `whatsapp_templates`, `customers.whatsapp_opt_in*`. The uncommitted code's `ensure*Schema()` would create them on first cold start after deploy — automatic and additive, but the owner previously required explicit, pre-verified application. Deploying the code without deciding this is the risk. |
| C2 | Status webhooks never processed | **HIGH** (defect in uncommitted code) | `await whatsapp.handleStatusUpdates(payload)` was inserted **inside the intercept callback** (`src/routes/whatsapp.ts` line 71). `handleWebhook` only invokes the intercept for inbound *text messages*, so a statuses-only Meta delivery (the normal case) is ignored, and when it does run it executes once per inbound message. Must move to route level, once, before `handleWebhook`. |
| C3 | Distribution recovery cron bypasses policy | **HIGH** (uncommitted code) | `/api/cron/whatsapp-distribution` sends directly from the queue **without** the opt-in/opt-out, 24h-window and template checks the send endpoint enforces, and without using the atomic claim machinery (double-send race with the in-request queue). Also sends a hardcoded summary line, not the composed message. |
| C4 | No Vercel cron for the distribution queue | **HIGH** | `vercel.json` registers only charging + discovery crons. The WhatsApp distribution recovery endpoint exists but is never scheduled; a crashed/cold-stopped `setImmediate` queue is never resumed. |
| C5 | AMBIGUOUS rows have no resolution path | **HIGH** (design gap in uncommitted code) | Pre-send marking sets status `AMBIGUOUS`; `queued()` only picks `QUEUED` and `recoverStale()` only requeues `PROCESSING`, so a crash mid-send leaves a row AMBIGUOUS forever. A listing endpoint + admin panel exist, but there is no requeue/mark-failed action. |
| C6 | Real-PostgreSQL verification of new DDL/locking | **MEDIUM** | SQLite/pg-mem tests prove logic, not PG row-locking or the `engineSql` translation of the new tables. A disposable PG pass (e.g. `tools/crm-postgres-gate.mjs` pattern) is recommended before production DDL. |
| C7 | Charging cron ignores `CHARGING_ENABLED` | **MEDIUM** | The master switch gates only the in-process scheduler; `/api/cron/charging` runs whenever provider credentials exist, regardless of the documented master switch. |
| C8 | Upload silent `/tmp` fallback | **MEDIUM** (config-dependent) | If a production environment lacks `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`, uploads succeed into ephemeral `/tmp` and return `/images/...` URLs that 404 after recycle. Current production has the vars set (README + live behavior), but a guard refusing uploads when `NODE_ENV=production` and storage is unconfigured would be safer. |
| C9 | Live charging-status refresh on serverless | **MEDIUM** | The 15-minute status interval only exists in long-lived mode; Vercel gets one daily catalog sync. Acceptable but should be a documented decision (could add a `*/15` cron). |
| C10 | `npm audit` | **MEDIUM** | 1 moderate: `qs` (GHSA-6pq8-jhm2-2vcw), non-forced fix available (`npm audit fix`). |
| C11 | Legacy/broken deployment files | **LOW** | `server.js` (references removed modules — cannot boot), `Procfile`, `render.yaml` describe a superseded architecture and invite misconfiguration. |
| C12 | Dead code + unused deps | **LOW** | `src/lib/session-store.ts` (FileStore/connect-pg-simple) is imported by nothing; `express-session` + `connect-pg-simple` remain in dependencies (only `src/session.d.ts` types reference express-session). |
| C13 | Root clutter | **LOW** | `tmp-mic-import.ts` **committed** in `1277ce9` (accidental), untracked `tmp-vr.ts`, `smoke-test.js`, `fix-tests.js`, `.bak` files in `data/`. |
| C14 | Tracked runtime data | **MEDIUM** | `data/db.sqlite`, `data/cars.json`, `data/leads.json`, `data/settings.json` are tracked despite `.gitignore` (rules added after the files were committed). Local dev/business data rides in git history. |
| C15 | README out of date | **LOW** | Claims file/Postgres-backed sessions (actual: stateless signed cookies), `npm start` for local dev (needs build first), no Vercel deploy section. |
| C16 | Function bundle size / cold start | **LOW** | `includeFiles: "public/**"` ships the whole static site inside the function (works; CDN serves static first, so it only costs cold-start weight). Acceptable. |
| C17 | `package.json` scripts | **LOW** | `install:all` uses a Windows-only `copy` command and is broken elsewhere. |

Everything else in the Phase-2 checklist — serverless entry, filesystem persistence (none
needed), SQLite (local only), file uploads, sessions, static files, Express routing, API
routing, build output, Node version (`engines >=22.5.0`), env vars, 60s maxDuration,
scheduled jobs, external services — is **READY**.

## D. DATABASE — analysis and verdict

- **Where**: local `data/db.sqlite` (dev only); production Supabase PostgreSQL via
  `DATABASE_URL` (transaction pooler recommended). Nothing on the Vercel filesystem.
- **Engine choice**: `src/db/target.ts` — explicit `DB_ENGINE=postgres` locally, or
  `VERCEL`/`NODE_ENV=production + DATABASE_URL` in a real deployment; otherwise SQLite.
- **Existing data**: production was migrated and seeded earlier via
  `scripts/seed-supabase.ts` (cars seeded; `customers` table verified present, count 0);
  `supabase-seed.sql` exists locally (gitignored — contains business data, keep out).
- **What remains**: apply the uncommitted additive DDL (C1) — new-feature tables, no data
  migration required — after disposable-PG verification (C6).
- **Long-term**: JSON-document storage for `cars`/`leads` is simple and works, but limits
  SQL querying/aggregation as volume grows. **Not a launch blocker**; a columnar
  normalization can be a later, deliberate project. Supabase/PostgreSQL is confirmed as the
  right persistent store for long-term growth.

**Verdict: architecture READY; production schema gap for the uncommitted feature CRITICAL
(gates its deployment only).**

## E. FILE STORAGE — analysis and verdict

- Production: Supabase Storage — public `cars` and `hero` buckets (CDN URLs stored as
  strings in the car JSON), private `offers` bucket addressed by stable bucket-relative
  refs, exposed only via 60–300s signed URLs; deliberate private→public copy at publish.
- Upload path: multer memoryStorage → optional sharp resize → `storeUpload()`;
  deletion/ownership checks (`isOwnedImage`) on both stores; discovery image import
  re-validates bytes with sharp (format allowlist, pixel-count bomb cap).
- Buckets `cars`/`hero` must exist and be public; `offers` must exist and be private
  (owner console actions; docs/STORAGE-OFFERS-BUCKET.md).

**Verdict: READY in production; add the production guard for unconfigured storage (C8).**

## F. SESSIONS / AUTH — analysis and verdict

- Stateless HMAC-SHA256 cookie (`admin_session`): signed payload with `exp`, `httpOnly`,
  `sameSite=lax`, `secure` via `x-forwarded-proto`, 30-day rolling TTL. No server-side
  store, cold-start-proof. `SESSION_SECRET` and `ADMIN_PASSWORD` are **enforced** in
  production (createApp throws).
- Owner login: constant-time password compare (sha256+timingSafeEqual), DB-backed
  per-IP rate limiting (10/15min), 429 responses. Employee login: DB credentials,
  `authVersion` invalidation, role model with `requireAdmin` and per-route owner checks.
- Logout clears the cookie; protected admin routes verified by the 709-test suite.

**Verdict: READY.** Cleanup: delete the dead `src/lib/session-store.ts` and drop the two
unused session dependencies (C12) — this *removes* the last filesystem-session code rather
than adding anything.

## G. CHARGING SYSTEM / SCHEDULER — analysis and verdict

- Providers (all optional, credentials server-side only): **Open Charge Map** (free key,
  open-data-only filter, RW), **OCPI** (partner credentials handshake, locations/tariffs),
  **Kabisa** (no public endpoint today — disabled until granted). Normalization, dedupe
  (`dedupe_key`/`geo_key`, provider claims), status history, sync-run audit table.
- Storage: the eight `charging_*` Postgres tables (same on SQLite locally).
- Scheduling: in-process timers only in long-lived mode (guarded by `CHARGING_ENABLED`,
  unref'd); on Vercel, `vercel.json` cron hits `/api/cron/charging` with `CRON_SECRET`.
  Discovery mirrors this design.

**Verdict: READY on Vercel**, with C7 (cron ignores master switch), C9 (no status-refresh
cron) as consistency gaps to close, and the same cron pattern needed for the WhatsApp
distribution queue (C4).

## H. SECURITY — findings

Already in place (**READY**): Helmet + strict CSP (mapbox-conditional), CORS allowlist with
credentials, `trust proxy` for secure cookies, constant-time secret compare, DB-backed
rate limits on admin/chat/leads logins and forms, raw-body HMAC webhook verification
(fail-closed in production), SSRF guards + per-host politeness in discovery, upload type/
size/resize validation with sharp re-validation, private offer photos with short signed
URLs, production error masking (generic 500s, stacks server-side), secrets never logged
(`redactUrl`), `.env` never in git, cron bearer auth, CSP-safe admin, `LOGIN_MAX_ATTEMPTS`.

Open items: C10 (`qs` advisory, MEDIUM), C14 (dev DB in git, MEDIUM), C8 (upload fallback
guard, MEDIUM), plus C2/C3/C5 which are policy/integrity defects in the uncommitted
WhatsApp feature (HIGH). Mapbox token is public-by-design (documented, domain-restricted
recommendation stands). No hardcoded credentials found; `.env.example` documents every
variable with no real values.

## I. ENVIRONMENT VARIABLES REQUIRED (production)

**Required for boot/operation:** `DATABASE_URL` (Supabase transaction pooler),
`ADMIN_PASSWORD`, `SESSION_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`CRON_SECRET`, `SITE_URL`, `GEMINI_API_KEY` (or `OPENAI_API_KEY` with `AI_PROVIDER=openai`).

**WhatsApp (required before enabling the broker/distribution feature):**
`WA_PHONE_NUMBER_ID`, `WA_ACCESS_TOKEN`, `WA_VERIFY_TOKEN`, `WA_APP_SECRET`
(+ optional `WA_API_VERSION`). Meta subscriptions: `messages`, `message_status`.

**Optional/feature:** `OPENAI_API_KEY`, `AI_PROVIDER`, `AI_MODELS`, `CORS_ORIGINS`,
`LOGIN_MAX_ATTEMPTS`, `DOWN_PAYMENT_PERCENT`, `LOAN_MONTHS_MIN/MAX`, `MAPBOX_TOKEN` +
map knobs, `CHARGING_ENABLED` + `CHARGING_*` (OCM key etc.), `DISCOVERY_ENABLED` +
`DISCOVERY_*`, `BUSINESS_*` (AI prompt context).

**Local dev only (never on Vercel):** `DB_ENGINE=sqlite`, `DB_PATH`, `DATA_DIR`,
`UPLOAD_DIR`, `HERO_UPLOAD_DIR`, `SESSION_DIR`, `NODE_ENV=development`, `SKIP_MIGRATION`.
Vercel provides `VERCEL` and `NODE_ENV=production` automatically.

## J. EXACT FILES THAT MUST CHANGE (proposed — none changed yet)

| File | Change | Severity it closes |
|---|---|---|
| `src/routes/whatsapp.ts` | Move `handleStatusUpdates(payload)` from inside the intercept callback to route level, once, before `handleWebhook` (also fixes indentation) | C2 |
| `src/routes/cron.ts` | Route whatsapp-distribution through consent + 24h-window + template checks and the atomic claim machinery (or restrict it to requeueing stale/queued work) | C3 |
| `src/db/vehicle-request-distributions.ts` (+ route) | AMBIGUOUS resolution: requeue / mark-failed actions (admin) and a bounded auto-review | C5 |
| `vercel.json` | Add `whatsapp-distribution` cron entry (e.g. `*/10 * * * *`) | C4 |
| `src/routes/cron.ts` (charging) | Honor `CHARGING_ENABLED` in the charging cron | C7 |
| `src/lib/storage.ts` | Refuse uploads when `NODE_ENV=production` and storage is unconfigured (no silent `/tmp`) | C8 |
| `server.js`, `Procfile`, `render.yaml`, `smoke-test.js`, `fix-tests.js`, `tmp-mic-import.ts`, `tmp-vr.ts` | Delete (legacy/broken/clutter) | C11, C13 |
| `src/lib/session-store.ts`, `src/session.d.ts` | Delete dead FileStore; drop `express-session` + `connect-pg-simple` from dependencies (keep types only if still needed) | C12 |
| `.gitignore` / git index | `git rm --cached` the tracked `data/*` runtime files (owner decision: they hold the seed inventory) | C14 |
| `README.md` | Update sessions/build/deploy sections to the actual architecture | C15 |
| `package.json` | Remove `install:all`; `npm audit fix` for `qs` | C10, C17 |
| *(owner-gated, separate step)* production Postgres | Apply the additive 17H–17J DDL (or accept auto-apply on first cold start after deploy, with pre-verification on disposable PG) | C1, C6 |

## K. RECOMMENDED PRODUCTION ARCHITECTURE

**Keep exactly what is running now** — it is the correct target architecture:

- Vercel serverless (single Express function) + Vercel CDN static for `public/`
- Supabase PostgreSQL (transaction pooler) — the persistent store for all features
- Supabase Storage — public `cars`/`hero`, private `offers`
- Stateless signed-cookie sessions
- Vercel Cron for all scheduled work (charging, discovery, whatsapp-distribution)
- DB-backed rate limiting; no in-memory shared state anywhere

No Redis/KV, no long-running worker, no additional services are needed at current scale.
A future move of `cars`/`leads` to typed columns is optional growth work, not part of
launch readiness.

## L. MIGRATION PLAN

1. **Nothing to migrate for the live site** — it already runs the target architecture.
2. **Uncommitted feature tables**: additive only (`CREATE TABLE IF NOT EXISTS` + new
   columns), no data backfill. Verify the DDL once on a disposable PostgreSQL instance
   (C6; the `tools/crm-postgres-gate.mjs` pattern exists for this), then either apply
   explicitly to production with owner approval (precedent: the earlier authorized
   WhatsApp/customer DDL) or rely on first-boot `ensure*Schema()` after deploy — explicit
   pre-application is recommended for control and verification.
3. **Never** migrate by copying `data/db.sqlite` to production; it is dev-only
   (`scripts/seed-supabase.ts` is the sanctioned seeding path).

## M. DEPLOYMENT PLAN (safest order, owner-gated)

1. Fix the four uncommitted-feature defects (C2, C3, C4, C5) — local code only.
2. Add the production-storage guard (C8) and charging-cron switch (C7).
3. Full verification: typecheck, build, 709+ tests.
4. Disposable-PG DDL verification (C6), then apply additive DDL to production (C1).
5. Hygiene commit: delete legacy/dead files, untrack `data/*`, README, `npm audit fix`
   (C10–C17). Separate from feature commits for a clean revert point.
6. Commit + push the feature work (owner approval) → Vercel deploys.
7. Post-deploy live verification (read-only): health, admin, webhook GET 403, cron auth
   401, Meta `messages` + `message_status` subscriptions confirmed in the Meta dashboard.
8. Register `WA_*` secrets in Vercel before the feature's first real use.

---

## Phase-1 question checklist (1–20)

1. **DB stored**: SQLite `data/db.sqlite` locally; Supabase PostgreSQL in production.
2. **Engine**: dual SQLite/Postgres behind `src/db/target.ts` policy.
3. **Cars**: `cars` table (JSON documents) — public catalog; CRM inventory tables separate.
4. **Leads**: `leads` table + CRM `customer_leads`.
5. **Categories**: `settings` k/v (`site.categories`).
6. **Settings**: `settings` k/v table.
7. **Charging data**: eight `charging_*` tables, provider-synced.
8. **Admin sessions**: stateless HMAC cookie; no server-side store.
9. **Car images**: Supabase Storage `cars` bucket (prod) / `public/images/cars` (dev); URLs in car JSON.
10. **Hero images**: `hero` bucket / `public/images/hero`.
11. **Filesystem dependency**: local dev only; production uses DB + Storage only.
12. **Persistent-storage features**: all DB data, uploaded images, rate limits.
13. **Background jobs**: charging sync, discovery, WhatsApp distribution recovery — all cron-based on Vercel.
14. **Env vars**: see section I.
15. **External credentials**: Meta, Google/OpenAI, OpenChargeMap, OCPI/Kabisa, Mapbox, Supabase.
16. **Express on Vercel**: yes — exported app, no listen, serverless-safe patterns throughout.
17. **Public website served**: yes — verified live (CDN HIT on static).
18. **/admin in production**: yes — verified 200.
19. **/api/* routes**: yes — health verified live; full surface covered by tests; the uncommitted feature routes will 500 until C1's DDL is applied.
20. **vercel.json routing**: the `/(.*) → /api/index` catch-all is **correct for this architecture** (verified live, static CDN-cached ahead of the function); crons need the whatsapp-distribution addition (C4).

## Confirmation

Read-only audit only: no code changes, no dependency changes, no commits, no pushes, no
deploys, no production reads/writes beyond public GET requests, no real WhatsApp or Meta
API calls. Live checks were unauthenticated public GETs to the production site.
