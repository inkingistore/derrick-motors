# Phase 0 Audit — Dealer / CRM / Inventory Feasibility

**Status:** read-only audit. No application code, schema, config, or deployment was changed.
**Database used:** isolated local SQLite only (`data/db.sqlite`, and `:memory:` for tests). **Production Supabase was not contacted.**
**Secrets:** no credentials, tokens, session values or customer personal data appear in this report.

Findings are labelled **[VERIFIED]** (read from the current repository) or **[ASSUMPTION]** (stated as a belief, not yet proven).

---

## 1. Verified current architecture

### 1.1 Stack and shape

| Layer | What is actually there | Evidence |
|---|---|---|
| Runtime | Node.js + TypeScript, Express 4 | `src/app.ts`, `package.json` |
| Build/run | `tsc` → `dist/`, `tsx watch src/index.ts` for dev | `package.json` scripts |
| DB abstraction | One driver interface, two engines. SQLite (`node:sqlite`) locally, PostgreSQL (Supabase) in production, chosen by `DATABASE_URL`/`SUPABASE_DB_URL` | `src/db/driver.ts:29-32`, `src/db/connection.ts:18` |
| DDL strategy | Schema written once in *SQLite flavour* and regex-translated to Postgres by `engineSql()` | `src/db/driver.ts:21-27` |
| Auth | Single shared admin password → **stateless signed cookie** (HMAC-SHA256, no server session store, no users table) | `src/middleware/stateless-session.ts`, `src/routes/admin-auth.ts` |
| Frontend | Server sends static HTML/vanilla JS; no framework, no bundler | `public/`, `src/routes/pages.ts` |
| Admin UI | One page, hash-routed views (`#/inventory` …), one `VIEWS` map | `public/admin/index.html`, `public/admin/admin.js:2576-2587` |

### 1.2 Route surface (all verified)

Public: `GET /api/cars`, `POST /api/chat`, `GET|POST /api/whatsapp/webhook`, `GET /api/whatsapp/status`, `POST /api/leads`, `GET /api/settings`, `GET /api/categories`, `GET /api/charging/stations`, `GET /api/charging/meta`, `GET /api/health`.

Admin-only (`requireAdmin`, `src/middleware/require-admin.ts`): `POST /api/admin/login|logout`, `GET /api/admin/me`, `POST /api/admin/upload`; full CRUD on `/api/cars`; `GET /api/leads`; scrape `/scan`, `/import`, `/sites`, `/sites/backfill`; enrich; charging `/health`, `/sync`; the entire `/api/discovery/*` family (~30 endpoints incl. approve/price/publish/reject/duplicate, CSV import/export); `/api/cron/*` (guarded by `CRON_SECRET`).

### 1.3 Persistence models — three different patterns coexist

**[VERIFIED]** This is the single most important finding for the proposed design.

1. **JSON-document tables** — `cars` and `leads` are literally `(id INTEGER PRIMARY KEY, data TEXT NOT NULL)` holding a serialised object (`src/db/schema.ts:12-13`). Fields are untyped at the DB level; `POST /api/cars` whitelists only a fixed `TEXT_FIELDS` list (`src/routes/cars.ts:40-52`) and **silently drops any field not on it** (confirmed: `source_url` cannot be set through the car API).
2. **Relational tables** — `charging_*` and `discovery_*` are proper normalised tables with typed columns, foreign keys, and indexes (`src/db/charging-ddl.ts`, `src/db/discovery-ddl.ts`).
3. **Flat history table** — `scrape_history (id, data TEXT)` added most recently, storing per-host JSON via `src/db/scraped-sites.ts`.

So the codebase already contains a working precedent for the relational modelling a dealer/CRM subsystem needs — `discovery_*` is effectively a mini-CRM for *listings*.

### 1.4 The existing `discovered_vehicles` model (closest prior art)

**[VERIFIED]** `discovered_vehicles` already separates concepts the proposal needs to separate:
- Three distinct prices as three columns: `source_price`/`source_currency`, `reference_price_min/max_rwf`, `retail_price_rwf` — with a stated rule that only an explicit admin call writes retail (`src/db/discovery.ts:579-586`).
- A **second table `discovery_source_links`** for "the same physical vehicle appears on several source sites", keyed `UNIQUE (source_key, source_url)`, with `reassign()` to move a link to the canonical vehicle (`src/db/discovery.ts:859-947`).
- Duplicate detection that **flags, never merges** (`src/services/discovery/dedupe.ts:6-25`).
- An append-only `discovery_decisions` log (the existing "activity history" pattern, `src/db/discovery-ddl.ts:193-203`).

**This directly answers requirement 6's shape for vehicles: one canonical record + many source links is already the house pattern.** What does *not* yet exist is a dealer entity, a customer entity, requirements, matches, or follow-up tasks.

### 1.5 Vehicle catalog as it reaches the public

**[VERIFIED]** The public site renders **only** `cars` rows. `GET /api/cars` → `public/js/main.js` filters/sorts/paginates and `cardHtml()` renders one card per row; `/car/:id` → `car.html` (`src/routes/pages.ts:30`). Nothing from `discovered_vehicles` is public: publication is the *only* path and it writes an ordinary `cars` row (`src/routes/discovery.ts:574`, `discovered_vehicles.markPublished`). **One row currently equals one card equals one detail page.**

---

## 2. Existing capabilities vs missing capabilities

| Needed for the proposal | Exists today? | Where / gap |
|---|---|---|
| Public catalog of vehicles | ✅ | `cars` + `main.js` + `car.html` |
| Multiple source listings for one vehicle | ✅ (for drafts) | `discovery_source_links` |
| Per-source photos, price, availability | ✅ (for drafts) | `discovered_vehicles` columns |
| Flag-don't-merge duplicate handling | ✅ | `dedupe.ts` |
| Append-only decision/activity log | ✅ | `discovery_decisions` |
| Admin hash-routed views + nav | ✅ | `VIEWS`, `#view-*` sections |
| **Dealer / dealership entity** | ❌ | No table, no route, no type anywhere |
| **Individual physical vehicle (VIN-level unit)** | ❌ | `vin` exists only on draft rows; `cars` has no VIN concept |
| **Customer entity** (distinct from a lead) | ❌ | `leads` = `{name, phone, interest, at}`, JSON blob |
| **Customer requirements** | ❌ | Only per-car *financing* requirements (`CarFinancing`), not customer needs |
| **Matches (requirement ↔ vehicle)** | ❌ | Nothing |
| **Follow-up tasks** | ❌ | Nothing |
| **Dealer offers** (dealer × vehicle × price) | ❌ | Nothing |
| **Activity history for customers** | ❌ | Only discovery-scoped decisions |

**[VERIFIED]** A search for `dealer|customer|requirement|follow-up|activity|match|offer` across `src/` returns **no such tables or repositories** — only incidental English prose in comments and `SourceKind = 'dealer'` (a source category, unrelated).

### 2.1 CRM-adjacent logic that already exists and should be reused

- **`Lead`** captured publicly (`POST /api/leads`) and listed admin-only. Today it is name/phone/interest only — a de-facto lightweight customer record. **[VERIFIED]**
- **Financing engine** (`src/services/financing.ts`) computes per-car payment options; a customer requirement could reference it rather than re-implement. **[VERIFIED]**
- **AI agent / enrich** (`services/agent.ts`, `ai-enrich.ts`) — enrichment pattern reusable for matching, though model quotas are constrained (`config.ts:9-16`). **[VERIFIED]**

---

## 3. Proposed data and UI changes (design only — nothing applied)

### 3.1 Modelling principle

Follow the existing house rule from `discovery_*`: **canonical record + attributed child rows + flag-don't-merge + explicit publish gate.** New tables should be typed relational tables (like `discovery_*`), not JSON blobs (like `cars`/`leads`), because the proposal needs joins, uniqueness and FK integrity.

### 3.2 Proposed tables (sketch, not DDL to run)

```
dealers             (id, public_id, name, legal_name?, phone, email?, location,
                     status, notes, created_at, updated_at)
                     -- a seller/partner we source from or broker for

vehicle_models      (id, make, model, variant, model_year, body_style,
                     powertrain_type, canonical_specs…)      ← the "displayed once" layer
physical_vehicles   (id, model_id FK, vin?, plate?, condition, mileage_km,
                     color, ownership: 'dealer'|'derrick', location, status,
                     created_at, updated_at)                 ← one real unit

dealer_offers       (id, physical_vehicle_id FK, dealer_id FK,
                     price_amount, currency, availability,
                     offer_url?, observed_at, notes,
                     UNIQUE(dealer_id, physical_vehicle_id, observed_at))
                     -- dealer-specific price/availability/photos

offer_photos        (id, offer_id FK, url, attribution, position)

customers           (id, public_id, name, phone, email?, source: 'lead'|'walkin'|…,
                     created_at, updated_at)                 -- promotes Lead

customer_requirements (id, customer_id FK, make?, model?, model_year_min/max?,
                     budget_min/max, powertrain?, body?, max_mileage?,
                     status, created_at, updated_at)

matches             (id, customer_id FK, requirement_id FK,
                     physical_vehicle_id FK, offer_id?, score,
                     status: 'suggested'|'offered'|'rejected', created_at)

activity_events     (id, subject_type, subject_id, actor, action, detail, created_at)
                     -- mirrors discovery_decisions

follow_up_tasks     (id, customer_id FK, requirement_id?, match_id?,
                     assignee, due_at, status, notes)
```

**[ASSUMPTION]** Column sets above are a defensible starting point, not a specification — they need your confirmation (see §7).

### 3.3 How the public catalog shows a model once while admin keeps offers separate (requirement 6)

Two viable shapes; the choice is a real design decision:

**Option A — canonical `physical_vehicles` published as one `cars` row (matches existing publish gate).**
Admin keeps N dealer offers for one unit; the public card shows the chosen/default offer's price + photos. Reuses `markPublished`-style linking (add `published_car_id` on `physical_vehicles`). Lowest risk: the public side is untouched, `cars` stays the single rendering source.
*Trade-off:* "display once" is enforced by convention (one published car per unit), not by the DB.

**Option B — new public `vehicle_models` view.**
Public lists models; each model page aggregates available offers. Changes `GET /api/cars` contract and `main.js`/`car.html`.
*Trade-off:* larger blast radius, and it breaks the current 1 row = 1 card assumption the whole front end relies on.

**Recommendation:** Option A for now. It satisfies requirement 6 (admin sees separate offers, actual units, dealer photos and prices; public sees one card) **without altering the public API contract**, and it reuses a proven gate. Option B can follow if you later want model-level browsing.

---

## 4. Security and migration considerations

### 4.1 Security

- **[VERIFIED]** Auth is a **single shared admin password**; there is no user, role or dealer identity. A "dealer" in the proposal is currently only a data row, never a login. If dealers must log in to manage their own offers, that is a **new auth subsystem**, not a table — currently out of scope and worth its own phase.
- **[VERIFIED]** `requireAdmin` is a simple session boolean; all new admin routes must carry it. Dealer-scoped access would need an ownership check the codebase does not yet have.
- **[VERIFIED]** PII: `leads` stores name + phone. Promoting leads into `customers` **widens the PII footprint**. Keep it server-side; the public API must never expose customers. Note the standing constraint that PII must not be exposed.
- **[ASSUMPTION]** Supabase row-level security is not visible in this repo (no RLS policies found; `supabase-seed.sql` creates plain tables). Access control is enforced in Express, not the DB. Storing customer data in Supabase inherits that model.

### 4.2 Migration

- **[VERIFIED]** Schema creation is `CREATE TABLE IF NOT EXISTS` via `sql.addInit` (`connection.ts:19`), and additive changes use a `[table, column, ddl]` list pattern (`CHARGING_ADDITIONS`, `DISCOVERY_ADDITIONS`). New tables must be added to a DDL module and wired like the others; the Postgres path is regex-translated, so **DDL must stay inside the supported SQLite subset** (`driver.ts:21-27`).
- **[VERIFIED]** **`supabase-seed.sql` is stale.** It is a committed generated artifact (`scripts/seed-supabase.ts`) that contains neither `discovered_vehicles`/`discovery_*` nor `scrape_history`. Production schema is created by the app at runtime, so this file is documentation/seed only — but it is misleading and should be regenerated. **[Risk: low, but flag it.]**
- **[VERIFIED]** `data/db.sqlite` is tracked and currently modified in the working tree — local DB changes would be committed. Consider whether the DB file belongs in version control at all.
- **No migrations framework exists**; there is no versioned migration runner. Additive lists only. A CRM phase should follow suit.

### 4.3 Duplicate / data-quality risks

- **[VERIFIED]** The JSON-blob `cars` table means a "one physical vehicle" concept cannot be enforced by a constraint today; duplicates are possible and are *currently handled by flagging* in discovery only.
- **Risk:** if `physical_vehicles` is introduced while `cars` remains the public source, the two can drift (a car edited without its unit). Needs a defined sync/ownership rule.
- **Risk:** the existing `dedupe.ts` is built for *drafts vs drafts*; matching a requirement to a real unit is a different problem and should not be conflated.

### 4.4 Regression risks

- **Public API is frozen by constraint.** Any Option B work touches `GET /api/cars`, `main.js`, `car.html` — the highest-traffic, most-verified surface. Prefer additive changes.
- **`POST /api/cars` silently drops unknown fields.** New customer/vehicle fields must be added to the whitelist or they will vanish without error — an easy, silent bug.

---

## 5. Implementation sequence, test strategy, complexity

**Sequence (each phase independently shippable, additive, admin-only until the last):**

1. **Dealers + physical vehicles + offers** (admin-only, no public change). New DDL module + repositories + types + admin view. *Complexity: M–L.*
2. **Customers + requirements** (promote leads, add requirement capture). *Complexity: M.*
3. **Matches + follow-up tasks** (reuse the `discovery_decisions` activity-log pattern). *Complexity: M.*
4. **Public display** — Option A: publish a unit as an ordinary `cars` row via an existing-style gate. *Complexity: S–M* (because it reuses the publish path).
5. *(Optional, later)* Option B model-level browsing. *Complexity: L, public-contract risk.*

**Test strategy:** Vitest is already the harness (23 files, 311 tests). Add repository tests against `:memory:` SQLite per new repository (mirroring `scraped-sites.test.ts`), route tests using the existing authenticated-agent pattern, and explicit uniqueness/flag-don't-merge tests. Every phase must leave `tsc --noEmit` clean and the existing suite green.

**Complexity ledger:** models+offers **M–L**; customers+requirements **M**; matches+tasks **M**; public Option A **S–M**; Option B **L**; dealer-login subsystem (if ever wanted) **L** and separate.

---

## 6. Verified vs assumed — explicit

**[VERIFIED]** stack, driver abstraction, stateless auth, route inventory, the three persistence patterns, `discovered_vehicles`/`discovery_source_links` design, public rendering path, absence of any dealer/customer/requirement/match/offer/task code, `supabase-seed.sql` staleness, `POST /api/cars` silent field-drop.

**[ASSUMPTION]** proposed column sets; that Option A is preferable (§3.3); that dealer logins are undesired/out of scope; that the current front end can be left untouched by Option A. None of these are proven against your intent.

---

## 7. Questions that genuinely block a safe design

1. **Do dealers log in**, or are they only records an admin maintains? This decides whether an auth subsystem is in scope at all.
2. **What is the source of truth for a "physical vehicle"** — does `cars` remain the public record (Option A), or are you moving to model-level browsing (Option B)?
3. **Which entity does a customer requirement attach to** — a model/spec, or a specific unit?
4. **Is a "match" automatic (scored, like discovery dedupe) or an admin manual action?**
5. **Confirm `cars` may receive new whitelisted fields**, or whether all new data must live in new tables to keep `cars` untouched.
6. **May `leads` be migrated into `customers`**, given that widens stored PII?

I will not implement anything until you have reviewed this and answered what is blocking.
