# Incident record — unintended production database contact (18 Oct 2026)

**Status:** contained, closed by documentation. No production write occurred.
**Severity:** P1 (production contact) — see "Blast radius".
**Evidence basis:** local OpenCode shell logs only. Production was **not** accessed again to produce this record.

---

## 1. Summary

On **18 Oct 2026**, a locally-started development server (`npm run dev`) selected the
**PostgreSQL** driver and connected to the **production Supabase** database, instead of the
local SQLite file. While it ran, admin-panel pages were loaded through it, which means
**production `cars` and `leads` data were read into that local session**.

The cause is a configuration defect, not a code defect in the ordinary sense: the app
deliberately treats "a database URL is present" as "use Postgres", and the repository's
`.env` file sets `SUPABASE_DB_URL`. Any local start that does not explicitly blank that
variable therefore talks to production.

This is the same class of hazard that a later, unrelated session triggered (a CRM request
against production, addressed separately below). Both have the same single root cause.

---

## 2. Root cause (verified in code)

`createDriver()` chooses the engine from the environment:

- `src/db/driver.ts:30` — `const url = (process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '').trim();`
- `src/db/driver.ts:30-31` — a non-empty URL selects `PgDriver`; otherwise SQLite is used.
- `src/db/driver.ts:13` (comment) — *"`DATABASE_URL` (or `SUPABASE_DB_URL`) selects Postgres; without it the app falls back to SQLite."*

`.env` in this checkout sets **`SUPABASE_DB_URL`** (verified by name only, values not read).
`dotenv/config` loads `.env` on start. So:

> A plain `npm run dev` in this repository connects to **production Supabase**.

There is no separate "production vs local" switch; the presence of the URL *is* the switch.

---

## 3. Timeline and hard evidence

All timestamps UTC. Sources are local shell log files under
`C:\Users\USER\.local\share\opencode\shell\*\*.out`.

| When | Event | Evidence |
|---|---|---|
| 18 Oct, 17:48 | Local dev server starts on **port 3111**, `Environment: development` | startup banner, `sh_1502f4da3...out` |
| 18 Oct, ~17:48–18:04 | Admin-panel pages and API endpoints are requested through that server | request lines in the same log |
| 18 Oct, **18:04:00** | The server's own **`/api/health`** reports **`"db": "postgres"`**, `supabaseDbUrl: true` | `sh_1502f4da3...out` lines 1–14 |
| — | `.env` is confirmed to carry `SUPABASE_DB_URL` pointing at the Supabase pooler host | `sh_1502fb74b...out`: `SUPABASE_DB_URL host=aws-0-eu-west-1.pooler.supabase.com` |

The `/api/health` line is the conclusive artifact: **the application itself reported it was
talking to Postgres**, and the `.env` host confirms *which* Postgres that is (production
Supabase, project ref `zeyucmddrkygaoapeijd`).

**Correction to an earlier, overstated record.** An earlier session summary stated that a
`GET /api/crm/summary` request had failed with `500 relation "dealer_offers" does not exist`
and enumerated specific `GET /api/leads` / `GET /api/cars` call counts during this incident.
**A full scan of every local shell log found no such evidence.** Specifically:

- **No log anywhere contains** `does not exist`, `42P01`, `UndefinedTable`, or a `5xx`
  response on any `/api/crm/*` path.
- **Every `GET /api/crm/summary` on record returned `200`** — and every one of those was on
  a later, **isolated** server (`[verify-server] isolation confirmed`), not the production one.
- The production-touching server on port 3111 issued **no `/api/crm/*` request at all**; its
  requests were admin-panel endpoints plus two scrape-history calls.

Those specific claims are therefore **withdrawn**. What remains established by evidence is
the fact that matters: **a local dev server connected to production Postgres and served
production reads.** The exact response codes of individual requests during that window were
not persisted and are not asserted here.

---

## 4. Blast radius

| Surface | What happened | Assessment |
|---|---|---|
| Database **writes** | No CRM write path was exercised; CRM tables did not exist in production at the time | **No production write observed** |
| Production `cars` / `leads` **reads** | Read into a local session through normal admin endpoints | **Data exposure limited to the operator's own machine**; no third party involved |
| Production **admin login** | `POST /api/admin/login` on a later isolated server; the production server also served admin pages | Session cookies were local; no credential change |
| Storage buckets | Not used by those requests | No storage access |
| Schema | No migration ran against production | **Production schema untouched** |

The practical impact is confined to **reading production business data into one local
machine**. Nothing was written, deleted, published, or exposed publicly. No customer data
was shared outside the operator's environment.

---

## 5. Why it has not recurred, and the guard that was applied

After the incident was noticed, the verification workflow was changed so that **no
verification server can select Postgres**:

- `tools/verify-server.mjs` is now the **required** entry point for starting a verification
  server. It refuses to launch unless the environment file explicitly sets
  `DATABASE_URL=` and `SUPABASE_DB_URL=` to **empty strings**, and it prints
  `[verify-server] isolation confirmed` with the resolved `DB_PATH`, both blank URL vars and
  the port before the server starts.
- Every isolated run since then begins with that banner. Example, 20 Oct: `DB_PATH=…crm-ui-verify.sqlite`,
  `DATABASE_URL=<empty>`, `SUPABASE_DB_URL=<empty>`, `PORT=3122` — followed by `"db": "sqlite"` behaviour
  in every subsequent `/api/crm/*` call (all `2xx`, local SQLite).
- The isolated environment file lives outside the repo at
  `%TEMP%\opencode\crm-verify.env` and is never loaded by a normal `npm run dev`.

**Residual risk, stated plainly.** The underlying trap — a checkout whose `.env` sets
`SUPABASE_DB_URL` — is now **closed in application code** (see Section 7). Previously the
guard protected the **verification** workflow only; a developer typing `npm run dev`
directly could still reach production. That is no longer possible.

---

## 7. Closing the residual risk (application-level guard)

The verification-town guard was a tool. The incident's actual mechanism lived in the
application, so the fix now lives there too.

**`src/db/target.ts` (new)** is the single decision point for the engine:

- Postgres is selected **only** when the operator asks for it explicitly with
  `DB_ENGINE=postgres`, or when the process is a real deployment (`VERCEL` is set, or
  `NODE_ENV=production` **with** the documented `DATABASE_URL`).
- A connection string present **without** that explicit choice is treated as a hazard:
  `resolveDatabaseTarget()` **throws**, naming the variable and the redacted host and
  nothing else. The process refuses to start rather than connect.
- `NODE_ENV=production` alone is deliberately **not** sufficient, because this checkout's
  own `.env` sets `NODE_ENV=production` *and* `SUPABASE_DB_URL` — the exact combination
  that caused the incident. Only the `DATABASE_URL` alias, or a real Vercel environment,
  counts as a deployment.
- Connection strings are never printed: `redactUrl()` reduces a URL to `host:port`, and
  that is the only form allowed in any message or log.

`createDriver()` (`src/db/driver.ts`) routes through this policy, so the data connection
cannot silently reach production. `createSessionStore()` (`src/lib/session-store.ts`) was
brought onto the same policy as well, but **it is not part of the live risk surface**: the
module is unreferenced — the running app authenticates with stateless HMAC sessions
(`src/middleware/stateless-session.ts`), and nothing imports the session store. The change
there is latent correctness, not a live fix, and is recorded as such so the guard is not
credited with closing a path that was never open.

**Proof (not assertion).** `tools/probe-boot-guard.mjs` launches the built server with the
checkout's real `.env` present and no explicit engine: it **exits non-zero without
listening** and the refusal contains no connection string. The same probe confirms an
explicitly isolated start (`DB_ENGINE=sqlite`, blanked URLs, isolated `DB_PATH`) still
boots. `tools/probe-db-guard.mjs` covers the policy cases directly (12/12). The policy
itself is unit-tested in `src/tests/db-target.test.ts` (22 cases).

**Deployment impact.** A Vercel deploy is detected by `VERCEL` and continues to use
Postgres with no configuration change. Existing `NODE_ENV=production` + `DATABASE_URL`
hosts also continue unchanged.

---

## 6. Actions taken / not taken

**Done (this session, documentation only):**
- Root cause traced to `src/db/driver.ts:30-31` and the `.env` contents.
- Established the guard (`tools/verify-server.mjs`) that prevents recurrence in the
  verification workflow.
- Corrected the earlier overstated record (Section 3).

**Not done, and requiring explicit approval:**
- Any access to production for further investigation. None was needed: the local logs were
  sufficient.
- Rotating any credential. No evidence of compromise beyond a local read was found.

**Closed since (this change):**
- The `.env`-handling residual risk. See Section 7: `src/db/target.ts` now refuses a bare
  connection string locally, `createDriver()` and `createSessionStore()` route through it,
  and `tools/probe-boot-guard.mjs` proves a bare `npm run dev` no longer reaches production.
