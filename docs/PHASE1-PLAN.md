# Derrick Motors — Phase 1A+1B Implementation Plan
## Dealer Management · Canonical Vehicle Models · Physical Inventory · Dealer Offers · Duplicate Review · Activity History · Representative Public Listing

**Status:** plan only. **Nothing has been implemented, edited, created, deleted, renamed, migrated or deployed** outside this document.

**Change record.** This revision supersedes the previous all-phases draft. It is rewritten to cover **Phase 1A+1B scope only** and to absorb the owner's confirmed decisions (§3). Customers, requirements, matching workflows, follow-up tasks, dealer logins and WhatsApp automation are **removed from this phase's scope** and appear only as documented future dependencies (§4.3, §16.10).

**Verification basis.** Direct repository inspection (file paths and line references throughout), plus the earlier audit in `docs/PHASE0-AUDIT.md`. Where a detail could not be verified it is labelled **UNVERIFIED** with the evidence that would settle it.

**Database policy.** Isolated local SQLite only. **Production Supabase was not contacted, and no database was written.** No schema was created, altered or dropped.

**Labels used throughout:** **VERIFIED** (supported by repository evidence) · **PROPOSED** (design recommendation) · **ASSUMPTION** (not yet proven) · **RISK** (possible failure or adverse effect) · **OWNER DECISION REQUIRED** (needs explicit approval).

---

## 1. Executive summary

**VERIFIED.** The application is an Express 4 + TypeScript server built by `createApp()` (`src/app.ts:26`) over a single database driver interface with two engines: SQLite locally, PostgreSQL (Supabase) in production, selected by `DATABASE_URL`/`SUPABASE_DB_URL` (`src/db/driver.ts:29-32`). Schema is authored once in SQLite flavour and regex-translated to PostgreSQL (`src/db/driver.ts:21-27`). Authentication is a **single shared admin password** issuing a stateless HMAC-signed cookie; there is no users table, no roles and no row-level security (`src/middleware/stateless-session.ts`, `src/routes/admin-auth.ts`, `src/middleware/require-admin.ts:3-6`). The public catalog renders **only** `cars` rows (`src/routes/cars.ts:63-66` → `public/js/main.js`).

**VERIFIED.** Three persistence patterns coexist: JSON-document tables (`cars`, `leads`, `scrape_history` — all `(id, data TEXT)`), typed relational tables (`charging_*`, `discovery_*`), and one flat history table. The `discovery_*` subsystem already implements the structural ideas this phase needs — a canonical record with attributed child rows (`discovery_source_links`), three prices kept as three separate columns, flag-don't-merge duplicate detection, and an append-only decision log (`discovery_decisions`). Phase 1A+1B is therefore mostly **pattern reuse into new typed tables**, not invention.

**VERIFIED.** No dealer, physical-vehicle, model, offer or general activity-history code exists anywhere in `src/`. A targeted search returned only prose in comments and `SourceKind = 'dealer'` (an unrelated source category in the discovery subsystem).

**VERIFIED — the central constraint.** Today **one `cars` row = one public card = one detail page**, and `publishVehicle()` is the only function in the entire codebase that writes a `cars` row from a discovery (`src/services/discovery/sync.ts:846, 896-921`). **Model-level browsing does not exist and is not implemented by the current public catalog.** Any "one model appears once" requirement therefore requires *work*, and this plan states exactly what that work is.

**PROPOSED.** Phase 1A+1B adds new typed, admin-only relational tables and routes. The design **creates one representative `cars` row per published model** through an explicit, admin-driven, auditable gate modelled on `publishVehicle`. This preserves the existing public API, `public/js/main.js` and `car.html` **in the sense that no existing endpoint, response shape or rendering code is modified** — but it is *not* the same as "the public catalog already supports model-level browsing", which it does not. The distinction is spelled out in §6.

**RISK.** The largest risks are (a) silent field-dropping in `POST /api/cars` (`src/routes/cars.ts:40-52`), (b) the absence of any migration framework, (c) the SQLite→PostgreSQL translation subset, (d) PII widening if customer work starts early, and (e) over-merging distinct trims if `make+model+year` is treated as proof. Each is addressed in §7–§9 and §15.

---

## 2. Verified current architecture (with file references)

### 2.1 Entry points and server setup

**VERIFIED.** `createApp()` (`src/app.ts:26`) builds the Express app: helmet CSP (43-54), compression, CORS allowlist with credentials (64-73), `express.json()` (79), production guards requiring `SESSION_SECRET`/`ADMIN_PASSWORD` (84-89), `trust proxy` (93), stateless session middleware (95-104), static mounts for uploaded car/hero images (109-116), the static public directory (119-127), a `dbReady` gate before every route (133-135), route registration (137-149), the `/admin` page (152), clean-URL pages (155), a JSON 404 for `/api/*` (158-163), a branded HTML 404 (168-172), and a central error handler that hides stack traces (176-189).

### 2.2 Route registration and admin authorization

**VERIFIED.** `requireAdmin` is a two-line session-boolean gate (`src/middleware/require-admin.ts:3-6`) and is the application's **entire** authorization model:

```ts
export function requireAdmin(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  res.status(401).json({ error: 'Unauthorized' });
}
```

Registered route families (`src/app.ts:137-149`): `/api/admin`, `/api/cars`, `/api/chat`, `/api/whatsapp`, `/api/scrape`, `/api/ai/enrich`, `/api/leads`, `/api/settings`, `/api/categories`, `/api/charging`, `/api/discovery`, `/api/cron`, `/api/health`.

### 2.3 Database driver, init, DDL modules, additive columns, SQLite→PostgreSQL translation

**VERIFIED.** `sql` is a single driver chosen in `createDriver()` (`src/db/driver.ts:29-32`). Schema creation is queued as an init task: `sql.addInit(() => sql.exec(engineSql(sql.engine, CORE_DDL)))` (`src/db/connection.ts:18-19`). `engineSql()` rewrites exactly **three** patterns (`src/db/driver.ts:21-27`):

| SQLite source | PostgreSQL rewrite |
|---|---|
| `INTEGER PRIMARY KEY AUTOINCREMENT` | `SERIAL PRIMARY KEY` |
| `DEFAULT (datetime('now'))` | `DEFAULT to_char(now(), 'YYYY-MM-DD HH24:MI:SS')` |
| `REAL` | `DOUBLE PRECISION` |

**VERIFIED.** Additive columns use a `[table, column, ddl]` list: `CHARGING_ADDITIONS` (`src/db/charging-ddl.ts:197-202`) and `DISCOVERY_ADDITIONS` (`src/db/discovery-ddl.ts:213`, currently empty).

**VERIFIED.** DDL modules ship **no imports and no side effects**, deliberately, so seed scripts can reuse them (`src/db/discovery-ddl.ts:28-30`).

**VERIFIED.** Core tables are `cars`, `leads`, `scrape_history`, `settings`, `rate_limits` (`src/db/schema.ts:11-21`).

**VERIFIED.** Partial indexes are already used in production DDL — `CREATE INDEX IF NOT EXISTS … WHERE …` (`src/db/discovery-ddl.ts:129-131`) — and pass through `engineSql()` unchanged. PostgreSQL supports them, so this pattern is **safe to reuse**.

**RISK.** Anything outside those three rewrite patterns and the already-exercised index forms must be checked statement by statement. In particular: SQLite's `CHECK` constraints, `COLLATE NOCASE`, `ON DELETE`/`ON UPDATE` clauses and multi-column `UNIQUE` constraints are **not** rewritten and not currently exercised by any DDL module in this repo. They are standard ANSI and PostgreSQL supports them, but **UNVERIFIED** — no DDL module currently ships a `CHECK` or a composite `UNIQUE`. *Evidence needed:* a live round-trip test against a disposable PostgreSQL instance before relying on them. Mitigation in §7.5.

### 2.4 `cars`, `leads`, discovery, source links, dedupe, publication

**VERIFIED.**

- `cars`: `(id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL)` (`src/db/schema.ts:12`); repository `src/db/cars.ts`; the `Car` interface is `src/types.ts:50-78`.
- `POST /api/cars` whitelists a fixed `TEXT_FIELDS` list (`src/routes/cars.ts:40-52`) and **silently discards any field not on it**. Proven in the earlier session: `source_url` cannot be set through this route at all. The whitelist build is at lines 54-61.
- `leads`: `(id, data TEXT)` (`src/db/schema.ts:13`); shape `{name, phone, interest, at}` (`src/types.ts:80-86`); public `POST /api/leads` with no auth, admin `GET /api/leads` (`src/routes/leads.ts:8-31`). **No DELETE endpoint exists** — leads cannot be removed through the API at all.
- Discovery tables (`src/db/discovery-ddl.ts:31-204`): `discovered_vehicles` (typed, ~45 columns), `discovery_source_links`, `discovery_runs`, `discovery_errors`, `discovery_decisions`.
- Source links carry `UNIQUE (source_key, source_url)`; `reassign()` moves a link to the canonical vehicle (`src/db/discovery.ts:859-947`).
- Dedupe confidence ladder `definite | probable | possible | none`, **flags, never merges** (`src/services/discovery/dedupe.ts:6-25, 144-248`).
- `publishVehicle()` refuses without a retail price, on an ineligible powertrain, when rejected/archived, or when a duplicate flag is unresolved; it is idempotent via `published_car_id`; it writes exactly one `cars` row and records a decision (`src/services/discovery/sync.ts:853-924`).
- Admin decision routes gated by `requireAdmin`: price / approve / reject / publish / duplicate (`src/routes/discovery.ts:490-609`). Rejecting a published vehicle is explicitly refused (`src/routes/discovery.ts:559-563`).

### 2.5 Current admin UI

**VERIFIED.** One page (`public/admin/index.html`) with hash routing. Nav items at lines 55-64 (`#/dashboard`, `#/inventory`, `#/leads`, `#/testdrives`, `#/charging`, `#/catalogue`, `#/ai`, `#/reports`, `#/settings`, `#/system`). Views are `<section class="view" id="view-…">` at lines 92, 130, 206, 228, 258, 303, 509, 575, 600, 662. The router is the `VIEWS` map (`public/admin/admin.js:2576-2587`); `switchView()` toggles `.view` visibility and the nav `active` class (2597-2613). The catalogue view uses a tab strip (`disc-tabs`, `index.html:314-323`) with per-tab panels — a directly reusable component.

### 2.6 Public catalog API, cards, detail page, publication

**VERIFIED.** `GET /api/cars` (`src/routes/cars.ts:63-66`) → `public/js/main.js`: filters (116-178), `cardHtml()` renders one card per `cars` row (181-210), pagination slices the grid (229-233). Detail page route: `pagesRouter.get('/car/:id', sendPage('car.html'))` (`src/routes/pages.ts:30`). **One row = one card = one detail page.** Publication writes that row (`src/services/discovery/sync.ts:896-921`).

**VERIFIED — the honest conclusion.** It is **not currently possible** to show a model once while several offers exist, without either (a) publishing one representative `cars` row, or (b) changing the public contract. The plan chooses (a) and details the required work in §6.

### 2.7 Financing services

**VERIFIED.** `src/services/financing.ts` defines `FINANCING_METHODS = ['cash','tungaTaxi','tungaIyawe','withoutBank']` (line 3), labels, default deposits, draft document checklists, a disclaimer, `normalizeFinancing()` validation, and `withFinancingSummary()` used by `GET /api/cars` (`src/routes/cars.ts:9, 65`). `CarFinancing`/`FinancingMethodConfig` live in `src/types.ts:7-48`. Financing is stored **inside each car's JSON**, deliberately, so it needs no migration (`src/types.ts:4-6`). Public financing UI: `public/financing.html` + `public/js/financing.js`.

### 2.8 Existing tests and their setup

**VERIFIED.** Vitest, `environment: 'node'`, `include: ['src/tests/**/*.test.ts']`, `fileParallelism: false` (`vitest.config.ts`). Tests run against **`:memory:` SQLite** with `SKIP_MIGRATION=1` and empty-string overrides of `DATABASE_URL`/`SUPABASE_DB_URL`/`SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`, with an explicit comment that this hard-isolates the suite from production (`vitest.config.ts:8-27`). Admin password in tests is `testpass`; the pattern is `request.agent(createApp())` + `POST /api/admin/login` (`src/tests/scraped-sites.test.ts:18-22`). **Current suite: 311 tests across 23 files.**
*Note:* this figure is carried from the earlier session's verified run. This planning task did not re-run the suite, because no application code changed and the brief forbids irrelevant test claims.

### 2.9 Activity logs, scheduling

**VERIFIED.** The only activity log is `discovery_decisions` (`src/db/discovery-ddl.ts:193-203`), scoped to a `vehicle_id` foreign key. It is **not** reusable as a general-purpose activity log for arbitrary subjects without change — which is why a new `activity_events` table is required (§7.3).

**VERIFIED.** Scheduled execution is **pull-based HTTP cron**, not an in-process scheduler: `/api/cron/charging` and `/api/cron/discovery`, guarded by `CRON_SECRET` (`src/routes/cron.ts:17-62`). Vercel invokes them. Background schedulers exist but are disabled by default (`CHARGING_ENABLED=false`, `DISCOVERY_ENABLED=false`, `src/config.ts:41, 115`).

### 2.10 Environment variables and deployment constraints

**VERIFIED.** Admin: `ADMIN_PASSWORD`, `SESSION_SECRET`, `LOGIN_MAX_ATTEMPTS` (`.env.example:1-7`). Database/storage: `DATABASE_URL`/`SUPABASE_DB_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (9-25). Deployment: `CRON_SECRET`, `CORS_ORIGINS`, `NODE_ENV`, `PORT` (27-38). AI: `AI_PROVIDER`, `GEMINI_API_KEY`/`OPENAI_API_KEY`, `AI_MODELS`; free-tier quota is explicitly tight (`src/config.ts:9-16`). Business: `BUSINESS_*`, `DOWN_PAYMENT_PERCENT`, `LOAN_MONTHS_MIN/MAX`. WhatsApp: `WA_*`. Charging and discovery have large blocks (65-171). Build/deploy: `npm run build` → `tsc`; `vercel.json`, `render.yaml`, `Procfile`, `server.js` present.

**VERIFIED — deployment constraint.** Production is Vercel serverless with Supabase PostgreSQL and Supabase Storage; the local filesystem is **not persistent** there. This forbids any design that depends on local files (e.g. storing offer photos on disk) in production.

---

## 3. Confirmed business decisions (final for this planning exercise)

These are treated as **requirements**, not assumptions. Where a decision closes a previously open question, the original reference is noted.

| # | Confirmed decision | Consequence in this plan |
|---|---|---|
| C1 | **Dealers do not log in.** Only the Derrick Motors admin manages dealer records, offers and internal data. Dealer auth and self-service are out of scope. | All Phase 1A+1B routes are admin-only. No dealer identity, no ownership check, no dealer UI. Closes old **Q1**. |
| C2 | **Each canonical model appears once** in the public catalog, even when several dealers offer vehicles of that model. | One representative `cars` row per published model (§6). |
| C3 | **Customers contact Derrick Motors**, not the underlying dealers. | No dealer name, contact, or offer URL in any public field. |
| C4 | **Dealer-specific information and internal offers stay private.** | Dealer/offer tables are never joined into a public response (§9). |
| C5 | Phase 1A+1B designs a **representative public listing per model**. | §6 in full. |
| C6 | **Do not imply one representative vehicle's price, photos or availability describe every offer** for that model. | §6.4: presence-conservative photo rule; price labelled as a Derrick Motors listing price; availability is per-listing, never "models available". |
| C7 | The plan must explain how the representative listing is **chosen, reviewed, updated, withdrawn and protected** against stale or misleading information. | §6.3, §6.5, §6.6. |
| C8 | **Preserve existing public behaviour where possible, but identify the actual work required.** Do not pretend the `cars`-based catalog already does model-level browsing. | §2.6 states plainly it does not; §6.7 lists the real work; §6.8 the regression risks. |
| C9 | Customers may have **flexible, incomplete requirements** and need not know the exact model. | Requirements are **not implemented in 1A+1B** (§4.3). The schema reserves nothing that would force a model choice later. |
| C10 | **Minimum required customer fields are name and phone.** Requirements may be captured later or remain incomplete. | Recorded as a future-phase requirement only. |
| C11 | Budget, model, year range, vehicle type, powertrain, location, condition, mileage, payment preference are **optional where practical**. | Recorded for the future phase; deliberately not schematised now. |
| C12 | **Full customer CRM is later phases.** 1A+1B must not implement it prematurely. | `customers`, `customer_requirements`, `matches`, `follow_up_tasks` are **out of scope**; documented as dependencies only. |
| C13 | **Matching is admin-controlled.** Future matching may suggest candidates, but only the admin may confirm a match or present an offer to a customer. | Out of scope; stated in §4.3 so the future phase honours it. |
| C14 | **No automatic customer contact, dealer contact, or customer-data disclosure.** | No outbound messaging of any kind in 1A+1B. |
| C15 | **Detailed matching belongs to the later matching phase.** | Not in scope. |
| C16 | **Prefer new typed relational tables** for dealer, model, physical-vehicle, offer and activity data. | §5 schema: all typed, none JSON-blob. |
| C17 | **Do not use the JSON `cars` or `leads` tables as the primary store** for the new subsystem. | The new subsystem's primary store is entirely new tables. `cars` is written only as a publication *output* (§6). |
| C18 | **Do not modify or migrate `cars` or `leads`** unless a specific necessary change is presented as a separate owner decision. | `src/db/schema.ts` is untouched. §6.7 tabulates the only `cars` interaction. |
| C19 | **Preserve existing records and public API behaviour.** | No existing endpoint, request or response shape changes (§8.4). |
| C20 | **Reuse current abstractions and supported DDL patterns only after verifying their limitations.** | §2.3 limitations; §7.5 the three-pattern discipline. |
| C21 | **Keep all existing leads and their submission flow intact.** No migrate, rewrite, merge or delete of leads in 1A+1B. | `POST /api/leads` and `GET /api/leads` wholly untouched. |
| C22 | A **non-destructive lead-to-customer linking approach may be documented for a later CRM phase.** | §4.3 records the intended approach; nothing is built. |
| C23 | **Phone-number matching must never silently merge customer identities.** | Future-phase rule; recorded so no design precedent contradicts it. |
| C24 | **Never automatically merge** potentially duplicate models, vehicles or dealer offers. Use flags and admin review. | §7.4. |
| C25 | **Model identity is a candidate key, not proof.** `make + model + model_year` may help identify candidates but must not be treated as sufficient proof two variants are identical. **Keep variant and trim available for review.** | §5.1: **no uniqueness constraint** on the model key; normalization is advisory only. |
| C26 | **Do not introduce a uniqueness constraint that could incorrectly merge distinct trims or vehicles.** | §5.2: `vehicle_models` has **no** unique model key. `physical_vehicles` has a unique *generated internal reference* only — which is a serial number, not an identity claim. |
| C27 | **Allow multiple dealer/vehicle relationships** where appropriate. | §5.2: `dealer_offers` is many-to-many (dealers × physical vehicles). |
| C28 | **Keep individual dealer offers separate and traceable** — their own prices, photographs, availability and verification timestamps. | §5.2: all four are offer-level columns; §7.2 offer lifecycle. |
| C29 | **Explain how duplicate active offers are avoided while offer history is preserved.** Do not assume a restrictive uniqueness rule without justification. | §5.4: a partial unique index avoids duplicate *active* offers per (vehicle, dealer) while the full history stays append-only. |
| C30 | **Use cautious availability wording** when availability has not been recently confirmed — e.g. *"Contact Derrick Motors to confirm availability."* | §6.5: the public rendering rule. |
| C31 | **Do not add or change `cars.status` values in this phase** without a separately documented owner decision. | Closes old **D4**. The plan must not use a new status. This is the hardest constraint in §6 and drives §6.5 + §6.9 (OD-1). |
| C32 | **Distinguish model publication from confirmation that a physical vehicle or offer is currently available.** | §6.5 and §6.6. |
| C33 | **Initial follow-up reminders are in-app / admin-dashboard only.** No WhatsApp or other outbound reminders in 1A+1B. | Closes old **D5/A4**. §4.3 records the future scheduling requirement; §13 mentions no notification work. |
| C34 | Explain later requirements for **reliable scheduling and reminder delivery** without implementing them. | §4.3. |
| C35 | **Document the identified Git/schema risks and safe handling recommendations.** Do **not** regenerate the seed, untrack the DB, modify the DB, or clean up unrelated Git changes in this task. | §10. No action taken. |

### 3.1 Previously open questions — now closed

| Old ID | Question | Resolution |
|---|---|---|
| Q1 / D-dealer | Do dealers log in? | **Closed by C1** — no. |
| D2 | Automatic vs manual matching? | **Closed by C13/C15** — admin-controlled; not in this phase. |
| D3 | Minimum customer/requirement fields? | **Closed by C10/C11** — name + phone required; the rest optional; not in this phase. |
| D4 | How to express "availability unconfirmed" publicly? | **Closed by C31** — no `cars.status` change; cautious wording instead (§6.5). |
| D5 / A4 | Reminders in-app or outbound? | **Closed by C33** — in-app only. |
| A1 | Is `make+model+year` the model identity? | **Superseded by C25** — a *candidate key only*, never proof, and explicitly **not** a uniqueness constraint. |
| A2 | Can several dealers offer one unit? | **Confirmed by C27** — yes, many-to-many. |
| A3 | Does "publish a model" mean one `cars` row? | **Confirmed by C2/C5/C17/C18** — yes, one representative `cars` row, `cars` itself unmodified. |

### 3.2 Questions still open after this brief

| New ID | Question | Why it blocks | Where |
|---|---|---|---|
| OD-1 ✅ **RESOLVED — Option 1A** | **How should an unconfirmed representative listing be rendered publicly**, given C31 forbids a `cars.status` change and C30 requires cautious wording? **Decided (owner-delegated):** 1A — existing status values kept, caution derived at read time and added additively. See §S1-11 | No longer blocks anything; drives the W1/W2 public edits | §6.5, §6.8, §6.9, §S1-11 |
| OD-2 ✅ **RESOLVED — Option A (blocking on publication only)** | **How should duplicate-model candidates be surfaced** — a blocking queue, or advisory hints only? **Decided (owner, 2026-10-21):** records are created and managed normally; **publication is blocked while duplicate review is unresolved**. Already in code (`isPublicationBlocked()` / `publishModel()` 409) | No longer blocks anything | §7.4 |
| OD-3 | **Reuse `dedupe.ts` by adaptation, or write a small parallel scorer** for this subsystem? Its current inputs are discovery-shaped (`DiscoveredCandidate` vs `DedupeExisting`). | Affects effort and coupling to the discovery subsystem | §7.4 |
| **OD-4** | **Photo hosting for offer photos** — verified: **both existing buckets (`cars` and `hero`) are PUBLIC**, so a photo URL there is not private regardless of whether the UI shows it. Admin-session-only *display* does not make the object private. See §S1-4a/S1-4b | Decides the storage design, and whether the privacy requirement (C4) can be met at all | §5.5, §S1-4 |
| OD-5 | **Representative photo selection** — must the admin pick photos explicitly per published listing (plan's assumption), or inherit the representative offer's photos automatically? | Affects C6 compliance and the admin UI | §6.4 |
| OD-6 | **Staleness window** in days before an offer's `verified_at` renders as unconfirmed. Plan proposes a default with a named constant; the exact number is the owner's. | Drives the public caution rule | §6.5 |
| OD-7 | **Money representation** — **whole RWF integers**; the new routes reject non-integers. This **corrects** the earlier "minor units" proposal, which contradicted Annex S1 (see §16.4). | Affects every price column | §5.5, §S1-2 |

---

## 4. Scope, non-goals and future dependencies

### 4.1 In scope for Phase 1A+1B

Mapped 1:1 to the brief's §4:

1. **Admin-managed dealer records** (§5, §7.1).
2. **Canonical vehicle models** (§5, §7.1).
3. **Individual physical vehicles** (§5, §7.1).
4. **Dealer offers** — offer-specific prices, photographs, availability, source/reference information, last-confirmed timestamps (§5, §7.2).
5. **Duplicate detection and admin review, without auto-merging** (§7.4).
6. **An activity-history foundation** recording important dealer, vehicle and offer changes (§7.3).
7. **The architecture for publishing one representative public listing per model** (§6).
8. **Admin navigation and screens** (§8.2).
9. **Relational schema, indexes, foreign keys, constraints, validation, safe archival** (§5, §7).
10. **Security controls keeping internal data admin-only** (§9).

### 4.2 Explicit non-goals

**PROPOSED — out of scope, per the brief and decisions C12–C15, C33.**

- Customer records, customer requirements, matching workflows, follow-up tasks.
- A complete CRM.
- Dealer logins, dealer dashboards, dealer self-service.
- WhatsApp or any outbound automation or reminder.
- Any change to `cars` or `leads` schema, and any migration of their data.
- Any change to `cars.status` values (C31).
- Any public endpoint exposing dealer, offer or internal data.
- Regenerating `supabase-seed.sql`, untracking `data/db.sqlite`, or any Git housekeeping (C35).
- Model-level *browsing* (a public view that lists models without a representative `cars` row) — that is Option B, deliberately deferred (§6.7).

### 4.3 Future dependencies to document, not build

**PROPOSED — recorded so later phases integrate cleanly.**

- **Customers (1C).** Minimum required fields **name + phone** (C10). Everything else optional (C11). A non-destructive lead-to-customer link is intended: a `customer_lead_links (customer_id, lead_id, linked_by, linked_at)` join table that **references** existing `leads` rows without altering them (C21, C22). `phone_key` (digits only, country code normalised) would be **indexed but not unique**, and any match surfaces as "possible existing customer" for admin review — **never** a silent merge (C23).
- **Requirements (1C).** Must tolerate a customer who does not know the model (C9). Every attribute beyond a link to the customer is nullable. Nothing in 1A+1B's schema should force a model choice.
- **Matching (1D).** Admin-controlled (C13). The system may *suggest* candidate offers; only an admin action may confirm a match or transition it to "presented to customer" (C14). No automatic contact of any kind.
- **Follow-up reminders (1E).** In-app / admin-dashboard only (C33). **Reliable scheduling is the hard part and is deferred:** the deployment offers only pull-based HTTP cron guarded by `CRON_SECRET` (`src/routes/cron.ts:17-62`), and the local filesystem is not persistent on Vercel. A trustworthy reminder feature would need a durable due-date query plus a scheduled trigger that actually fires reliably — which is *not* the same thing as an in-process timer. Worth its own design pass. **No outbound channel** is proposed.
- **Activity history spine.** `activity_events` is created in 1A (§7.3) specifically so later phases write to an existing log rather than each inventing one.

---

## 5. Proposed domain model and entity relationships

**PROPOSED.** Every table below is **new**, typed, relational and admin-only. Conventions follow `discovery_*`: `INTEGER PRIMARY KEY AUTOINCREMENT` (translated to `SERIAL`), `TEXT` ISO-8601 timestamps defaulting to `datetime('now')`, `NULL` for unknown (never a placeholder), explicit foreign keys, and uniqueness enforced **only** where the business rule is genuinely real.

### 5.1 Model identity — the crux (C24–C26)

**VERIFIED.** The codebase already normalizes identity for comparison: `buildDedupeKey()` (`src/db/discovery.ts:192-204`) and `normalizeName()` (`src/services/discovery/dedupe.ts:51-59`), with a confidence ladder that **flags rather than merges** (`src/services/discovery/dedupe.ts:6-25`).

**PROPOSED.** `vehicle_models` holds canonical values. A **candidate key** is computed and stored for *finding* candidates:

- `make_key`, `model_key` = normalized make/model (trimmed, case-folded, punctuation stripped, whitespace collapsed).
- `model_year` stored as given (nullable, because a customer or a listing may not state it).
- `dedupe_key` = the concatenated normalized string, stored for auditability and indexed for candidate lookup.

**The decisive design point — there is NO unique constraint on any of these.** This directly implements C25 and C26:

- `make + model + model_year` may identify a *candidate*, never proof. `BYD Qin Plus EV 2023` and `BYD Qin Plus Plus 2023` are plausible candidates to *look at together*; nothing may merge them automatically.
- **Variant and trim are always retained** (`variant`, `trim`, `body_style`) and are shown side by side in the review queue (C25).
- The **only** unique key on `vehicle_models` is a **generated, non-semantic `public_id`** — an opaque identifier that makes no claim about what the vehicle *is*.

**RISK — false splits.** Without a unique key, one real model can accidentally be created twice. *Mitigation:* the create flow **must** run the candidate query and present near-matches (same `make_key`+`model_key`, any year, plus fuzzy variant/year neighbours) before allowing creation, and must record the admin's decision. Machine suggests; human decides — the same rule C24 imposes on duplicates.

**RISK — false merges.** *Mitigated by construction:* no automatic merge path exists in the schema at all. The only merge is an explicit admin action that writes an `activity_events` row naming both source records.

### 5.2 Tables (sketch — **not DDL**, no table will be created until approved)

```
dealers                                   -- C1, C27, C28
  id                    INTEGER PK AUTOINCREMENT
  public_id             TEXT NOT NULL UNIQUE        -- opaque
  name                  TEXT NOT NULL
  legal_name            TEXT
  phone                 TEXT
  email                 TEXT
  whatsapp              TEXT
  location              TEXT
  city                  TEXT
  country               TEXT DEFAULT 'RW'
  supported_vehicle_types TEXT                     -- free text/enum list, advisory
  status                TEXT NOT NULL DEFAULT 'prospect'   -- prospect|active|inactive
  notes                 TEXT
  archived_at           TEXT                       -- NULL = live  (archive, never delete)
  created_at            TEXT NOT NULL DEFAULT (datetime('now'))
  updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
  INDEX (status), INDEX (name)

vehicle_models                            -- C2, C24, C25, C26
  id                    INTEGER PK AUTOINCREMENT
  public_id             TEXT NOT NULL UNIQUE        -- the ONLY unique key
  make                  TEXT NOT NULL
  model                 TEXT NOT NULL
  variant               TEXT                       -- retained for review (C25)
  trim                  TEXT                       -- retained for review (C25)
  model_year            INTEGER
  body_style            TEXT
  powertrain_type       TEXT
  canonical_specs_json  TEXT                       -- descriptive only, never identity
  make_key              TEXT NOT NULL              -- normalized, ADVISORY
  model_key             TEXT NOT NULL              -- normalized, ADVISORY
  dedupe_key            TEXT NOT NULL              -- normalized candidate key, ADVISORY
  review_status         TEXT NOT NULL DEFAULT 'DRAFT'
                        -- DRAFT|NEEDS_DATA|READY|PUBLISHED|WITHDRAWN|ARCHIVED
  duplicate_of_id       INTEGER REFERENCES vehicle_models(id)   -- flag, never a merge
  duplicate_score       TEXT                       -- definite|probable|possible|none
                                                   -- added at owner approval (M-1); mirrors
                                                   -- physical_vehicles.duplicate_score
  duplicate_decision    TEXT                       -- NULL until an admin decides
  duplicate_decided_by  TEXT
  duplicate_decided_at  TEXT
  publication_status    TEXT NOT NULL DEFAULT 'INTERNAL'       -- INTERNAL|APPROVED|PUBLISHED|WITHDRAWN
  published_car_id      INTEGER                    -- link to the public cars row (see §6)
  approved_by           TEXT
  approved_at           TEXT
  archived_at           TEXT
  created_at            TEXT NOT NULL DEFAULT (datetime('now'))
  updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
  INDEX (make_key, model_key), INDEX (dedupe_key), INDEX (review_status),
  INDEX (publication_status)
  -- NO UNIQUE INDEX ON (make_key, model_key, model_year). Deliberate. (C26)

physical_vehicles                         -- C26, C27, C32
  id                    INTEGER PK AUTOINCREMENT
  public_id             TEXT NOT NULL UNIQUE
  internal_ref          TEXT NOT NULL UNIQUE       -- generated serial, e.g. DM-2026-000123
                                                   -- a serial number, NOT an identity claim
  model_id              INTEGER NOT NULL REFERENCES vehicle_models(id)
  vin                   TEXT                       -- nullable; not every vehicle has one
  plate                 TEXT
  condition             TEXT                       -- new|used|...  (advisory)
  mileage_km            INTEGER
  exterior_color        TEXT
  interior_color        TEXT
  location              TEXT
  ownership             TEXT DEFAULT 'unknown'      -- derrick|dealer|unknown
  operational_status    TEXT NOT NULL DEFAULT 'unknown'
                        -- available|reserved|sold|in_transit|unknown
                        -- internal only; NEVER written to cars.status (C31)
  duplicate_of_id       INTEGER REFERENCES physical_vehicles(id)
  duplicate_score       TEXT                       -- definite|probable|possible|none
  duplicate_decision    TEXT
  duplicate_decided_by  TEXT
  duplicate_decided_at  TEXT
  archived_at           TEXT
  created_at            TEXT NOT NULL DEFAULT (datetime('now'))
  updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
  INDEX (model_id), INDEX (vin), INDEX (plate), INDEX (operational_status)
  -- Two units of the same model are two rows. Nothing collapses them. (C26)

dealer_offers                             -- C27, C28, C29
  id                    INTEGER PK AUTOINCREMENT
  public_id             TEXT NOT NULL UNIQUE
  dealer_id             INTEGER NOT NULL REFERENCES dealers(id)
  physical_vehicle_id   INTEGER NOT NULL REFERENCES physical_vehicles(id)
  asking_price          INTEGER                    -- whole RWF (OD-7, §S1-2); NULL = unpublisheded
  currency              TEXT NOT NULL DEFAULT 'RWF'
  availability          TEXT NOT NULL DEFAULT 'unknown'
                        -- confirmed|unconfirmed|withdrawn|expired|unknown
  source_url            TEXT
  reference_url         TEXT
  notes                 TEXT
  verified_at           TEXT                       -- last time an admin confirmed with the dealer
  verified_by           TEXT
  status                TEXT NOT NULL DEFAULT 'draft'
                        -- draft|pending_verification|active|unavailable|withdrawn|archived
  superseded_by_id      INTEGER REFERENCES dealer_offers(id)  -- history chain
  archived_at           TEXT
  created_at            TEXT NOT NULL DEFAULT (datetime('now'))
  updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
  INDEX (dealer_id), INDEX (physical_vehicle_id), INDEX (status),
  INDEX (availability), INDEX (verified_at)

offer_photos                              -- C28, C30, OD-4
  id                    INTEGER PK AUTOINCREMENT
  offer_id              INTEGER NOT NULL REFERENCES dealer_offers(id)
  url                   TEXT NOT NULL              -- meaning depends on OD-4 (P1: private object; P2: external URL)
  attribution           TEXT                       -- internal note only, never public
  position              INTEGER NOT NULL DEFAULT 0
  is_representative     INTEGER NOT NULL DEFAULT 0 -- admin's explicit choice (OD-5)
  archived_at           TEXT                       -- NULL = live; archive, never delete (§7.6, C28)
  created_at            TEXT NOT NULL DEFAULT (datetime('now'))
  INDEX (offer_id, position)

activity_events                           -- item 6; the spine for later phases
  id                    INTEGER PK AUTOINCREMENT
  subject_type          TEXT NOT NULL   -- dealer|vehicle_model|physical_vehicle|dealer_offer
  subject_id            INTEGER NOT NULL
  actor                 TEXT NOT NULL               -- admin identity/label (single shared admin today)
  action                TEXT NOT NULL               -- see §7.3 vocabulary
  from_state            TEXT
  to_state              TEXT
  detail_json           TEXT                        -- old→new values, ids, reasons
  created_at            TEXT NOT NULL DEFAULT (datetime('now'))
  INDEX (subject_type, subject_id, created_at DESC), INDEX (action), INDEX (created_at)
```

**PROPOSED — deliberately absent from this phase:** `customers`, `customer_requirements`, `matches`, `follow_up_tasks`, `customer_lead_links`. Adding them now would be exactly the premature CRM work C12 forbids.

### 5.3 Index, foreign-key and constraint rationale

**PROPOSED.**

- **Indexes exist for the query that will actually run**: offer lookup by dealer and by vehicle (the two admin screens), candidate-model lookup by `dedupe_key`, duplicate-queue lookup by `review_status`, activity lookup by subject and recency, and staleness lookup by `verified_at`.
- **Foreign keys** are declared on every relationship. **RISK — `ON DELETE` behaviour is not specified.** SQLite only enforces foreign keys when `PRAGMA foreign_keys=ON`, and PostgreSQL always enforces them; the two engines therefore differ unless that pragma is set. *Evidence needed:* whether `SqliteDriver` sets it — **UNVERIFIED** in this inspection. **Mitigation:** the design **never hard-deletes** (§7.6), so `ON DELETE` behaviour is not load-bearing. If a hard delete is ever needed, this must be settled first.
- **Uniqueness** appears in exactly three places, each a real business rule:
  1. `public_id` on each table — opaque, non-semantic.
  2. `internal_ref` on `physical_vehicles` — a generated serial number.
  3. The **partial** index below, which the brief's C29 asks the plan to justify.

### 5.4 Avoiding duplicate active offers while preserving history (C29)

**PROPOSED.** The honest problem: a dealer may legitimately have several offers for the same physical vehicle over time (price changes, withdrawal, re-offering), but should not have two *simultaneously active* offers for the same vehicle, which would be ambiguous.

The plan **does not** put a blanket `UNIQUE (dealer_id, physical_vehicle_id)` — that would forbid history and is exactly the "restrictive uniqueness rule without justification" C29 warns against.

Instead:

- **No unique constraint on the offer table at all.** History is append-only: a price change or a withdrawal leaves the previous row intact and creates or supersedes it (§7.2).
- Duplicate **active** offers are prevented by a **partial unique index**, using a form already exercised in this repo (`src/db/discovery-ddl.ts:129-131`):
  ```sql
  CREATE UNIQUE INDEX IF NOT EXISTS ux_dealer_offers_one_active
    ON dealer_offers (dealer_id, physical_vehicle_id)
    WHERE status = 'active';
  ```
- Anything outside `status='active'` (draft, pending verification, unavailable, withdrawn, archived) is excluded from the constraint, so history accumulates freely.

**ASSUMPTION.** That "one active offer per (dealer, vehicle) pair" is the right grain. If a dealer legitimately lists one vehicle in two distinct campaigns at once, the grain must widen (e.g. include a `campaign` column). *Confirmation needed — recorded as **OD-8**.*

**RISK.** The constraint means an admin cannot *make* a second offer active without explicitly withdrawing the first. That is intentional — it forces a decision — but the admin UI must say so clearly rather than surfacing a raw SQL error (§8.2).

### 5.5 Validation, money and photos

**PROPOSED.**

- **Money:** whole RWF integers, and the new routes **reject non-integers**. RWF has no subdivision, and the existing catalog treats `price` as a whole number throughout (§S1-2, OD-7 — this **corrects** the earlier draft's minor-unit proposal; see §16.4). Applies to `dealer_offers.asking_price`, the representative listing price, and the value copied into `cars.price`.
- **Prices are never overwritten silently.** Every change writes an `activity_events` row (§7.2).
- **URLs** validated as `http(s)` only, length-capped, and stored as text. Never fetched by the server in this phase.
- **Enums** validated server-side against an allow-list, mirroring `parseStatus()` (`src/routes/cars.ts:32-37`) and `setReviewStatus()` (`src/db/discovery.ts:554-568`).
- **Unknown fields are rejected, not dropped** — deliberately the opposite of `POST /api/cars` (`src/routes/cars.ts:40-61`), whose silent field loss is a known RISK (risks 1 and 3 in §14, and §6.8 risk 3).
- **Photos (OD-4) — CORRECTED by §S1-4a.** The earlier draft proposed storing offer photos in the existing `cars` bucket. **That recommendation is withdrawn.** `README.md:203-207` states the `cars` bucket is **public** because "the website loads photos straight from the CDN URL", and `src/lib/storage.ts:58` returns the `/storage/v1/object/public/…` form for it; the `hero` bucket is created identically and returns the same form (line 53). **A URL in either bucket is readable by anyone who has it, whether or not the UI links to it**, and there is no signed-URL capability anywhere in the codebase. Storing confidential dealer photos there would breach C4. **The design is not decided; see §S1-4b for the three options and the recommended private-storage design.** Independently of that decision: no photo is ever placed on a public listing unless an admin explicitly marks it representative (OD-5, §6.4).

### 5.6 Entity-relationship diagram

**PROPOSED** — the six relationships the brief's §5A asks for.

```
                    ┌──────────────────┐
                    │     dealers      │  (admin-managed; no login — C1)
                    │  status, contacts│
                    └────────┬─────────┘
                             │ 1
                             │
                             │ N            MANY-TO-MANY (C27)
                    ┌────────┴─────────────┐
                    │    dealer_offers     │  price, photos, availability,
                    │  verified_at, status │  source/reference, history chain
                    └────────┬─────────────┘
                             │ N
                             │
                             │ 1
                    ┌────────┴─────────────┐
                    │  physical_vehicles   │  internal_ref (serial), vin?, plate?,
                    │  duplicate flags     │  condition, mileage, ownership
                    └────────┬─────────────┘
                             │ N        one model, MANY distinct units (C26)
                             │
                             │ 1
                    ┌────────┴─────────────┐
                    │   vehicle_models     │  canonical; variant/trim retained (C25)
                    │  NO unique model key │  candidate key is ADVISORY only
                    └────────┬─────────────┘
                             │ 1
                             │
                             │ 0..1   explicit admin publish (C2, C5)
                    ┌────────┴─────────────┐
                    │  cars  (EXISTING)    │  ONE representative row per model.
                    │  untouched schema    │  NO schema change (C18); NO new status (C31)
                    └────────┬─────────────┘
                             │ 1
                             │
                             │ 1      public catalog (same shape; feed filters
                             │        a withdrawn listing — §S1-1a / W2)
                    ┌────────┴─────────────┐
                    │ public card + detail │  price = Derrick Motors listing price
                    │  cautious wording    │  "Contact Derrick Motors to confirm
                    └──────────────────────┘   availability." (C30)

  ┌────────────────────────────────────────────────────────────────────────┐
  │ activity_events  ──(subject_type, subject_id)──▶  dealers               │
  │   append-only log for ALL of the above; not a foreign-key child of any  │
  │   single table, so it can record changes to any of them.                │
  └────────────────────────────────────────────────────────────────────────┘
```

**Readings of the diagram that matter:**

1. **`dealers` ↔ `physical_vehicles` is many-to-many, resolved through `dealer_offers`.** One vehicle may be offered by several dealers; one dealer may offer several vehicles (C27).
2. **`vehicle_models` 1 → N `physical_vehicles`.** Two units of one model are two rows and stay distinct (C26).
3. **`vehicle_models` 0..1 → `cars`.** The representative public listing. A model with no published listing simply has no public row (C2, C5).
4. **`activity_events` attaches to the others by a soft `(subject_type, subject_id)` pair**, not a hard FK — the same shape decision as `discovery_decisions`, generalised so one table can log everything (item 6).
5. **`cars` appears in the diagram only as a publication *output*.** Its schema is unchanged and it stores no dealer or offer data (C17, C18).

---

## 6. Representative public listing design

### 6.1 The verified starting point (C8)

**VERIFIED.** The current public catalog has **no model concept at all**:
- `GET /api/cars` returns `cars` rows (`src/routes/cars.ts:63-66`).
- `public/js/main.js` renders **one card per row** (`cardHtml()`, lines 181-210) and paginates over rows (229-233).
- `/car/:id` renders one detail page per row (`src/routes/pages.ts:30`).

So "each canonical model appears once in the public catalog" is **not** something the existing catalog already does. It requires a deliberate mechanism. The plan below supplies one. **Nothing in this plan claims the public frontend can stay untouched *and* deliver model-level browsing** — those are two different statements, and §6.7 separates them.

### 6.2 The chosen mechanism: one `cars` row per published model (C2, C5, C17, C18)

**PROPOSED.** A model is published by **creating exactly one `cars` row** through an explicit, admin-only, auditable gate modelled on `publishVehicle` (`src/services/discovery/sync.ts:853-924`). The link is `vehicle_models.published_car_id`.

Why this shape:

- It reuses a **proven, already-shipped gate** rather than inventing a publication path.
- `cars` needs **no schema change** (C18).
- `GET /api/cars`, `main.js` and `car.html` keep their **existing contract**, so there is no response-shape change (C19). **One qualification, stated here so it is not discovered later:** the *shape* does not change, but the *contents* must change for a withdrawal to be expressible at all — see §S1-1a and W2 in §6.7.
- Publication is **idempotent**: if `published_car_id` is set, re-publishing returns the existing row rather than creating a second (`sync.ts:860-862` pattern).
- The number of public listings for a model is therefore bounded by **one row per model**, which is precisely C2.

**VERIFIED contrast.** `publishVehicle()` is documented in-repo as *"the only function in the subsystem that writes to `cars`"* (`src/services/discovery/sync.ts:846`). The new gate is a **second, separate** such function for the new subsystem. This is worth stating plainly: after 1F there will be two distinct publish paths, and the plan proposes they stay separate rather than one being refactored into the other (refactoring the discovery path would violate C19).

### 6.3 How the representative listing is chosen, reviewed, updated and withdrawn (C7)

**PROPOSED.** A five-step, fully auditable lifecycle. Every step writes an `activity_events` row (§7.3).

| Step | Admin action | Guard | Audit |
|---|---|---|---|
| **1. Select representative** | Admin marks one `dealer_offer` per model as the representative offer (`dealer_offers` gets an `is_representative` flag, or the model stores `representative_offer_id` — **PROPOSED**, see OD-5) | The offer must belong to a `physical_vehicle` of that model | `representative_selected` |
| **2. Choose photos** | Admin explicitly marks which `offer_photos` are fit for public use (`is_representative`) (C6, OD-5) | Presence-conservative rule, §6.4 | `representative_photos_set` |
| **3. Set the listing price** | Admin sets the **Derrick Motors listing price** for the model — conceptually identical to the existing rule that only an explicit admin call writes `retail_price_rwf` (`src/db/discovery.ts:579-586`) | Must be > 0, mirroring `src/routes/discovery.ts:500-502` | `listing_price_set` |
| **4. Approve & publish** | `publication_status` `INTERNAL → APPROVED → PUBLISHED`; publication creates the one `cars` row and stores `published_car_id` | Refuses: no representative offer, no price, offer `withdrawn`/`archived`, model `ARCHIVED`, unresolved model-duplicate flag | `model_approved`, `model_published` (with the new `car_id`) |
| **5. Update / withdraw** | An update **edits the same `cars` row** (never creates a second). A withdrawal sets `publication_status='WITHDRAWN'` and **removes the row from the catalog feed**; the `cars` row itself is **kept and its `status` is not changed** (see §S1-1a for the exact mechanism and the public-code cost) | A second publish is refused while `published_car_id` is set | `model_updated`, `model_withdrawn` (reason recorded) |

**PROPOSED — the duplicate-publication guard.** Because C2 wants exactly one listing per model, publication must refuse if `published_car_id` is already set. The admin's only way to a second listing is an explicit **withdraw-then-republish**, both logged. This is what makes accidental duplicate representative listings impossible without a recorded decision (§11, test 9).

### 6.4 Representative photos and prices without misrepresenting other offers (C6)

**PROPOSED.** This is the requirement most easily got wrong, so the rules are conservative.

**Photos — the presence rule.** A photo may appear on a public listing only if it is a photo of **the representative vehicle itself**. Specifically:

- Photos attached to *other* offers for the same model **never** render publicly, even if the model is published. No collage, no "more examples", no aggregate gallery.
- Public photos are always accompanied by availability context (§6.5), never presented as an unconditional gallery of "the model".
- No photo whose `attribution` indicates a third-party stock or dealer source is published without an explicit admin decision.

**Prices — the labelling rule.** The public price is the **Derrick Motors listing price for that model** — an offer *from Derrick Motors*, not a claim about what dealers charge. It is never a dealer's `asking_price` shown as if it were universal. Rationale: the existing subsystem already keeps three conceptually separate prices (`source_price`, `reference_price_*`, `retail_price_rwf` — `src/db/discovery-ddl.ts:80-86`) precisely so one cannot be mistaken for another.

**PROPOSED wording discipline.** Copy must not say "available from", "starting at", "models in stock", or anything implying the listing characterises every offer for the model. It should describe *this listing*.

**The four attributes, each with its own rule — because C5 of the brief names price, photos, condition *and* availability individually.**

| Attribute | Public rule | Why |
|---|---|---|
| **Price** | The admin-set **Derrick Motors listing price** for the model (§S1-2). Never a dealer's `asking_price` | A dealer's asking price is an internal, per-offer fact (C3/C4). Presenting it as the model's price would attribute one dealer's number to every offer |
| **Photos** | Only photos of **the representative vehicle**, and only where `isOwnedImage()` is true, after explicit admin selection (OD-5) | A photo of a different unit is evidence about that unit, not this listing (C6) |
| **Condition** | Describes **the representative physical vehicle only** — e.g. "2023, 14 500 km, used", taken from `physical_vehicles` | Two units of one model can differ in mileage, condition and history. Stating one unit's condition as the model's would be a false claim (C6) |
| **Availability** | Mandatory cautious sentence; never "in stock" without a recent `verified_at` (C30, §6.5) | Availability is per-unit and time-varying; §6.6 must not conflate publication with stock |

**PROPOSED — the condition trap, called out because it is the easiest to get wrong.** A `vehicle_models` row describes a *type*; `physical_vehicles` describes *one real car*. Condition, mileage and colour belong to the unit, never the model. The publication payload therefore takes its condition fields from the representative `physical_vehicle`, and the listing states that it describes a specific vehicle.

**RISK.** Even with these rules, a customer seeing one photo and one price may generalise. *Mitigation:* the availability sentence (§6.5) is mandatory on every representative listing, and the detail page states that the listing describes a specific vehicle offered by Derrick Motors.

### 6.5 Stale and unavailable offers on the public listing (C30, C31, C32)

**The hard constraint.** C31 forbids adding or changing `cars.status` values in this phase. **VERIFIED:** `cars.status` today is exactly `available | reserved | sold` (`src/types.ts:62`, `src/routes/cars.ts:14`). The plan therefore **cannot** express "availability unconfirmed" as a new status.

**PROPOSED — staleness is derived, never stored as a status.**

A representative listing is considered **fresh** when its representative offer has `verified_at` within a configurable window (default proposed: 30 days; **OD-6**) and its `availability` is `confirmed`. Otherwise the listing is **stale**.

**Three compliant options, because C30 and C31 together do not determine the rendering (OD-1):**

| Option | What it does | Needs public edits? | Trade-off |
|---|---|---|---|
| **1A — Availability sentence only** | `cars.status` keeps its existing values (default `available`). The mandatory cautious sentence *"Contact Derrick Motors to confirm availability."* is carried on the listing | **Yes** — one added field plus a rendering hook in `car.html`/`main.js` | Smallest public change; the sentence is honest but `status` still reads `available` |
| **1B — Status mapped conservatively** | Stale listing maps to the **existing** `reserved` value | **Yes** — a mapping in the publish gate, no new status | Uses only existing values (C31 satisfied) but repurposes `reserved`'s meaning — **misleading in a different way**, and therefore **not recommended** |
| **1C — Listings carry their own caution field** | The `cars` row carries a new *non-status* text field (e.g. an availability note) that the card/detail page renders | **Yes** — new field in the payload and a render hook | Cleanest separation of publication from availability (C32), but adds a field to the `cars` payload |

**Recommendation: Option 1A.** It is the minimum that satisfies C30, and it keeps `cars.status` semantically untouched.

**RISK.** Option 1A still requires a decision about whether the **stale** case is rendered differently from the **fresh** case at all. If the owner prefers *zero* frontend edits, that is Option 1A with the sentence always present — which changes nothing dynamically but still needs the field to exist. If the owner prefers *zero* public change of any kind, then staleness cannot be shown publicly and **C30 cannot be satisfied** for stale listings. **This tension is the reason OD-1 exists and must be answered before 1F.**

**PROPOSED — staleness also gates action:** a stale representative offer blocks publication, and an offer whose `verified_at` is beyond the window cannot be selected as representative.

**PROPOSED — the distinction C32 demands, stated once and repeated in the UI:** publication says *"Derrick Motors lists this model."* It does **not** say *"this specific vehicle is in stock today."* The two are separate columns, separate UI states and separate audit events.

### 6.6 Model-level deduplication: enforced or reviewed? (C24–C26)

**PROPOSED — reviewed, never enforced.** The brief's C24–C26 rule out any automatic merge, and §5.1 rules out a unique model key. So model-level "deduplication" is a **review workflow**, not a constraint:

1. Creating a model runs a **candidate query** on `dedupe_key`, plus a looser neighbour query on `make_key`+`model_key` across all years.
2. Matches are shown side by side — including `variant`, `trim` and `model_year` — and the admin chooses **"same model"** (link as duplicate candidate) or **"distinct model"** (proceed).
3. The decision is recorded (`duplicate_decision`, `duplicate_decided_by`, `duplicate_decided_at`) and logged.
4. An unresolved model-level duplicate flag **blocks publication** of the affected model, but never blocks its creation or its internal use — so admin work is never held hostage to a review.

**VERIFIED contrast — do not conflate the two levels.** `dedupe.ts` compares *draft listings* to *draft listings* (`src/services/discovery/dedupe.ts:144-248`). Model-level duplication (two `vehicle_models` rows describing the same real model) and vehicle-level duplication (two `physical_vehicles` rows describing the same physical unit) are **different problems with different evidence**:

| Level | Evidence | Never |
|---|---|---|
| **Model** | `make`+`model`+year similarity, variant/trim, admin knowledge | Never merge on `make+model+year` alone (C25) |
| **Physical vehicle** | `vin` equality (definite); same model + same `plate` (probable); same model + close mileage + shared photo (possible) | Never merge automatically |
| **Offer** | Same (dealer, vehicle) pair both `active` — prevented by the partial index (§5.4) | Never silently overwrite a price |

### 6.7 What public work is actually required (C8)

**VERIFIED** that no public code change is needed *to keep the existing catalog working*: publishing creates a `cars` row and the existing reader renders it.

**VERIFIED** that public work **is** required to satisfy C30/C31/C32 as written, because none of the three can be expressed with today's `cars` fields and a forbidden status — **and for the same reason, one further item is required to satisfy C7's withdrawal rule**: with no status and no schema change available, a withdrawn listing can only leave the public catalog by a change in the read path (§S1-1a). The honest bill of work follows.

| # | Work item | Required by | Can it be avoided? |
|---|---|---|---|
| W1 | A place to carry the availability caution on a published listing | C30, C32, OD-1 | Only if C30 is relaxed |
| W2 | A rendering hook so the card and detail page show that caution **and an explicit withdrawn state, plus the feed filter that excludes a withdrawn listing** | C30, C7, OD-1, OD-12 | Only if C30 is relaxed **and** withdrawal is left publicly invisible |
| W3 | The publish gate itself (model → one `cars` row) | C2, C5 | No |
| W4 | `is_representative` selection for offers/photos, surfaced in admin | C6, OD-5 | No |
| W5 | Staleness computation + its effect on publication and rendering | C7, C30, C32 | No |

**Why W2 now carries the withdrawal filter.** C31 forbids a `cars.status` change and C18 forbids a `cars` schema change, so a withdrawn listing cannot be marked anywhere in the data. The exclusion must therefore happen in code: in whatever builds the feed and in the detail page's render. `GET /api/cars` and `car.js` both read the *same* payload, so one server-side exclusion covers the grid and the detail lookup; the "no longer offered" render in `car.js` is then the frontend half. §S1-1a gives the exact locations.

**Explicitly NOT required (Option B, deferred):** rewriting `GET /api/cars` to return models, changing `main.js` to render one card per model, or building a model-level public browser. The plan does not do this, and §16 records it as a future phase.

**RISK — W1/W2 touch the highest-traffic surface in the app** (`car.html`, `main.js`). *Mitigation:* additive only — a new field on the payload and a conditional render; no existing field, selector or behaviour altered; regression tests for the existing card/detail rendering (§11, test 12).

### 6.8 Regression risks specific to publication

**RISK.**

1. **Two publish paths** now exist (discovery and this subsystem). If a model and a discovered vehicle describe the same real car, two `cars` rows can appear publicly. *Mitigation:* they are different subsystem records by construction; the plan does not attempt automatic cross-subsystem reconciliation, and flags this as a known, accepted limitation rather than a solved problem.
2. **A `cars` row can be edited outside the gate.** `PUT /api/cars/:id` exists (`src/routes/cars.ts:120`) and an admin editing inventory by hand could desynchronise a published listing from its model. *Mitigation:* record `published_car_id` and show the linkage in admin; reconciliation is manual. **Not solved by a constraint** — worth an OD if the owner wants enforcement.
3. **`POST /api/cars` silently drops unknown fields** (`src/routes/cars.ts:40-52`). If the publish gate writes through that route, the new caution field (W1) would be **silently lost**. *Mitigation:* the gate writes through the `cars` repository directly — exactly as `publishVehicle` does — not through the HTTP route. This is a concrete, verified reason to copy that pattern rather than reuse the route.
4. **Stale publication drift.** Nothing refreshes a published listing automatically. *Mitigation:* derived staleness (§6.5) plus an admin "needs attention" view (§8.2).
5. **Withdrawal semantics.** If withdrawal deletes the `cars` row rather than removing it from the feed, an existing `/car/:id` URL 404s. *Mitigation:* **PROPOSED** — keep the row, never delete it, and exclude it from the catalog feed in the read path (§S1-1a). **That exclusion is a public-code change** and belongs to the same work item as the availability caution (W1/W2), not to the schema. §6.7 counts it explicitly.
6. **A withdrawal is visible only if the read path knows about it.** Because `cars.status` may not change (C31) and the `cars` schema may not change (C18), the only place a withdrawal can be expressed publicly is the code that builds the feed and renders the detail page. **This is the one respect in which "existing public behaviour is preserved" is *not* literally true**, and §S1-1a states the exact cost.

**PROPOSED — how the existing inventory is preserved during rollout.** The brief asks this explicitly. The answer has **one honest qualification**: every *existing* car is unaffected, but a *newly withdrawn* listing requires a small read-path change (§S1-1a).

| Existing artefact | During rollout | Mechanism |
|---|---|---|
| Every current `cars` row | **Unchanged** | No migration; the schema is not touched and no data is rewritten |
| Its `/car/:id` URL | **Still resolves** | Rows are never deleted (§7.6); withdrawal removes a listing from the feed, it does not delete the row |
| Its card in the catalog grid | **Still renders** | `cardHtml()` (`public/js/main.js:181-210`) and pagination (229-233) are untouched |
| `GET /api/cars` response shape | **Unchanged** | Same endpoint, same fields for existing cars. Only a *new* field may be added for the caution (W1), which existing cars simply omit |
| The discovery publish path | **Unchanged** | `publishVehicle()` is not refactored; the new gate is a separate function (§6.2, risk 7) |
| Manual inventory editing | **Unchanged** | `POST`/`PUT /api/cars` keep their behaviour and their (imperfect) validation |
| `leads` and their flow | **Untouched** | C21 |
| **A withdrawal's public effect** | **⚠ Requires a read-path change** | `cars.status` cannot change (C31) and the `cars` schema cannot change (C18), so the only remaining public lever is the feed filter and the detail-page state — **W1/W2** (§S1-1a, §6.7). This row is the qualification: "the API contract is unchanged" is true of its **shape**, not of its **contents** once listings can be withdrawn |

**PROPOSED — the rollout order that makes this verifiable.** New tables and admin-only routes ship first (S2–S7) while **no public surface changes at all**; the publish gate, the caution rendering and the withdrawal filter (S8) ship last, behind the OD-1 decision. Until S8, the new subsystem is invisible to the public site. That ordering is what allows "existing catalog behaviour is preserved" to be *tested* rather than asserted (§12, test 13) — and it is why S8, not S2, is where the public-code cost actually lands.

### 6.9 Publication acceptance criteria (C5, C7, C30–C32)

**PROPOSED.** Publication may be approved only when all of the following hold:

- A model produces **exactly one** public listing, and re-publishing returns the existing one rather than creating a second.
- Publishing refuses without a representative offer, without a listing price, for a withdrawn/archived offer, for an archived model, and while a model-duplicate flag is unresolved.
- A listing whose representative offer is stale or unconfirmed renders the cautious sentence and is **never** presented as confirmed stock (C30).
- No dealer name, dealer contact, `asking_price`, `source_url` or internal reference appears anywhere in a public response or page (C3, C4).
- Every publication state change is present in `activity_events` with actor and timestamp.
- Existing card/detail rendering for non-model `cars` rows is unchanged.

---

## 7. Offers, duplicates, activity history, validation, archival

### 7.1 Admin workflows (brief §4, items 1–4)

**PROPOSED.**

- **Create dealer** → form → `POST /api/dealers`. `status='prospect'` or `'active'`. Duplicate-name warning shown (never blocked, never merged). Deactivation sets `status='inactive'`, never deletes. **IMPLEMENTED:** `dealers.candidates(name)` + `GET /api/crm/dealers/candidates`; the form warns live under the name field (`crmWarnDuplicateDealerName`) and states "You can still save — nothing is merged". Normalised comparison (case/whitespace), archived dealers included, the record being edited excluded.
- **Create model** → form with the near-match review step of §6.6. Variant/trim captured and retained (C25).
- **Create physical vehicle** → choose `model_id`; `internal_ref` is generated server-side and returned; `vin`/`plate` optional; duplicate flags computed and shown (§7.4).
- **Create offer** → choose `dealer_id` + `physical_vehicle_id`; enter `asking_price`, `availability`, `source_url`/`reference_url`; attach photos; the offer starts as `draft`.
- **Verify offer** → sets `verified_at`/`verified_by` and may move `pending_verification → active` (§7.2). This is the action that makes staleness meaningful.

### 7.2 Offer lifecycle, statuses and transitions (brief §5C)

**PROPOSED statuses.** The brief names draft, active, pending verification, unavailable, withdrawn and archived. The plan adopts those six exactly:

```
                       ┌──────────┐
                       │  draft   │  created, not yet checked
                       └────┬─────┘
                            │ submit_for_verification
                            ▼
                 ┌──────────────────────┐
                 │ pending_verification │
                 └───┬──────────────┬───┘
       verify →      │              │  ← cannot verify (e.g. dealer unreachable)
                     ▼              ▼
              ┌──────────┐   ┌───────────────┐
              │  active  │   │  unavailable  │
              └────┬─────┘   └───────┬───────┘
                   │                 │
     withdraw ─────┤                 ├───── re-verify
                   │                 │
                   ▼                 ▼
              ┌──────────────────────────┐
              │        withdrawn         │
              └────────────┬─────────────┘
                           │ archive
                           ▼
                    ┌────────────┐
                    │  archived  │
                    └────────────┘
```

**PROPOSED transition rules.**

- Only an admin action causes any transition. **No transition is automatic** (C13's spirit, applied here).
- **`active` is the only status eligible** for representative listing and for the partial unique index (§5.4).
- `withdrawn` and `archived` are terminal for that **row**; re-offering creates a **new row** linked by `superseded_by_id`, preserving history.
- Every transition writes `activity_events` with `from_state`, `to_state`, `actor`, timestamp.

**Price and availability history (brief §5C).**

**PROPOSED.** Never an in-place silent edit:

- Changing `asking_price` writes an `activity_events` row with `action='offer_price_changed'` and `detail_json` carrying `{from, to, currency}`.
- Changing `availability` writes `action='offer_availability_changed'` with `{from, to}`.
- Verifying writes `offer_verified` with the new `verified_at`.
- Withdrawing writes `offer_withdrawn` with a reason.
- Because history is a **log**, not overwritten columns, any past price/availability can be reconstructed by replaying events for that subject — the same principle as `discovery_decisions` (`src/db/discovery-ddl.ts:193-203`), generalised in §7.3.

**RISK.** The current price is a single mutable column; the *log* is the audit trail. If the log write fails while the column update succeeds, the two disagree. *Mitigation:* **PROPOSED** — write the event and the change in the same transaction where the driver permits it. **UNVERIFIED:** whether the driver abstraction exposes transactions; `sql.run`/`sql.all`/`sql.get` are the observed surface (`src/db/connection.ts`, `src/db/discovery.ts` passim). *Evidence needed:* read `src/db/base.ts` and the driver implementations. If no transaction surface exists, the fallback is "write the event first, then the change", biased so a partial failure leaves an event with no matching state — visible and correctable — rather than a silent change with no event.

### 7.3 Activity-history foundation (brief §4, item 6)

**VERIFIED.** `discovery_decisions` is scoped to `vehicle_id` and cannot serve as a general log (§2.9). A new table is required.

**PROPOSED — `activity_events`** (§5.2). Design notes:

- **Soft subject reference** `(subject_type, subject_id)` rather than a hard FK, so one table logs dealers, models, units and offers. Deliberate and stated.
- **Append-only.** No update, no delete — mirroring the discovery decision log's stance.
- **`detail_json`** carries the before/after payload, so a reader never needs a second table to understand a change.
- **Action vocabulary** (extensible). The original proposed set was: `dealer_created`, `dealer_updated`, `dealer_status_changed`, `vehicle_model_created`, `vehicle_model_updated`, `model_duplicate_flagged`, `model_duplicate_decided`, `model_approved`, `model_published`, `model_updated`, `model_withdrawn`, `physical_vehicle_created`, `physical_vehicle_updated`, `vehicle_duplicate_flagged`, `vehicle_duplicate_decided`, `dealer_offer_created`, `offer_price_changed`, `offer_availability_changed`, `offer_verified`, `offer_withdrawn`, `offer_archived`.
- **SIX ACTIONS ADDED during the repository step (now implemented, documented here).** The repository work needed names the original list did not contain. They are recorded as part of the vocabulary, not as ad-hoc strings, so the log stays enumerable:

  | Action | Written when |
  |---|---|
  | `dealer_offer_updated` | A non-transitional offer field changes, **or** an offer's `status` moves through the generic transition path (detail names the field) |
  | `offer_photo_added` | A photo reference is attached to an offer, or its `position` changes |
  | `offer_photo_archived` | A photo is archived, **and** when a photo is deliberately *unmarked* as representative (the decision is recorded either way) |
  | `representative_selected` | An offer is chosen as the model's representative offer (§6.3 step 1) — **vocabulary only; the selection mechanism is an open blocker, see §16.1** |
  | `representative_photos_set` | An admin marks a photo fit for public use (OD-5, §6.3 step 2) |
  | `listing_price_set` | The Derrick Motors listing price is set for a model (§6.3 step 3) |

- **Actor** is a label, because there is exactly one shared admin identity today (C1, §9.1). Storing the label keeps the log meaningful if identities ever arrive.

**PROPOSED — why this is a "foundation" and not a full feature:** it provides the write path, the table and an admin read view. Later phases (customers, matches, tasks) write to the same log instead of inventing their own — which is the point of creating it in 1A.

### 7.4 Duplicate review for models and vehicles (brief §5D, C24–C26)

**PROPOSED — candidate detection.**

- **Model level:** `dedupe_key` exact candidates + a looser `make_key`+`model_key` neighbour sweep across years. Variant/trim/year displayed for every candidate.
- **Vehicle level:** `vin` equality → `definite`; same `model_id` + same `plate` → `probable`; same `model_id` + mileage within a tolerance + a shared photo URL → `possible`; otherwise `none`.
- Thresholds live in **named constants**, not magic numbers, so they are auditable and adjustable.

> **Correction (2026-10-21, implementation status).** The vehicle `possible` rule above names
> "a shared photo URL", but **`physical_vehicles` has no photo linkage** (no photo/`image`
> column or join exists), so that condition **cannot be implemented as written**. In the code
> there are two stand-ins: the legacy ladder flags on mileage within tolerance alone
> (`physicalVehicles.duplicateCandidates`), and the OD-3 scorer
> (`src/services/duplicate-review.ts`) flags on matching colours or close mileage. Because the
> two rule sets can disagree, the candidate list now surfaces a pair found by **either**
> (T-D16), so no reviewable pair is silently dropped. **Which stand-in should define the
> review queue is an owner decision** (recorded as F9 in `CRM-COMPLETION-TRACKER.md` §8.2);
> nothing was changed silently. The model-level rule above is implemented as written, and the
> `probable` band is now reachable because the caller supplies variant/trim (T-D15).

**PROPOSED — admin review and safe resolution.**

- A review queue per level, showing candidate pairs with their evidence and their score.
- Resolutions: **"same"** (record `duplicate_of_id` + decision + actor + timestamp) or **"distinct"** (record the decision without linking). **There is no merge action at model level.** At vehicle level the plan also proposes **no physical merge** in 1A+1B — only flagging — because merging units would move offers between records and needs its own design.
- An unresolved flag **blocks publication** (§6.6) but never blocks creation or internal use.

**OD-2:** should the queue be blocking or advisory? **✅ DECIDED (owner, 2026-10-21): blocking **only for publication**, advisory everywhere else** — as the plan proposed. Records may be created and managed normally; publication is refused while a duplicate review is unresolved.
**OD-3:** reuse `dedupe.ts` by adaptation, or a small parallel scorer? `dedupe.ts`'s inputs are `DiscoveredCandidate`/`DedupeExisting`, i.e. discovery-shaped (§2.4). The plan's **recommendation** is a small parallel scorer for this subsystem, to avoid coupling CRM code to the discovery model — but the owner may prefer one shared implementation.

### 7.5 Validation, indexes, constraints and the DDL discipline (C20)

**PROPOSED.**

- **New DDL module**, modelled on `discovery-ddl.ts`: **no imports, no side effects**, one exported DDL string plus a `[table, column, ddl]` additions list (§2.3).
- **Stay inside the verified translation subset** (§2.3): use only `INTEGER PRIMARY KEY AUTOINCREMENT`, `TEXT` timestamps with `DEFAULT (datetime('now'))`, `REAL`→`DOUBLE PRECISION`, plain `CREATE TABLE IF NOT EXISTS`, plain `CREATE INDEX IF NOT EXISTS`, and the **partial index** form already shipped in `discovery-ddl.ts:129-131`.
- **Do not introduce** a `CHECK` constraint, `COLLATE NOCASE`, a `GENERATED`/`COMPUTED` column, or any expression index until a disposable PostgreSQL round-trip proves the translation. These are **UNVERIFIED** here (§2.3). *Evidence needed:* a test against a throwaway PostgreSQL instance.
- **Composite `UNIQUE`** is used by the shipping `discovery_source_links` (`UNIQUE (source_key, source_url)`, `src/db/discovery-ddl.ts`), so composite uniqueness **is** verified-safe. Only the *partial* unique index proposed in §5.4 needs the disposable-PG check.
- Validation is server-side, allow-list based, and **rejects unknown fields** rather than dropping them (§5.5).

### 7.6 Safe archival behaviour

**PROPOSED.** Nothing is hard-deleted, anywhere, in this phase:

| Entity | "Delete" means | Preserved |
|---|---|---|
| Dealer | `status='inactive'`, `archived_at` set | Every offer and every activity event |
| Model | `review_status='ARCHIVED'`, `archived_at` set | Units, offers, publication history |
| Physical vehicle | `archived_at` set | Offers and their history |
| Offer | `status='archived'` | Price/availability history via `activity_events` |
| Activity event | **cannot be deleted** | — |

**PROPOSED rationale:** archival preserves the audit trail and avoids the foreign-key/`ON DELETE` uncertainty of §5.3 entirely. It also matches the existing house stance in discovery (archive, don't delete; rejecting a published vehicle is refused outright — `src/routes/discovery.ts:559-563`).

---

## 8. API and admin UI plan

### 8.1 Proposed API surface — all admin-only

**PROPOSED.** Every route below sits behind `requireAdmin` (`src/middleware/require-admin.ts:3-6`), mirroring the existing pattern exactly.

- **Dealers:** `GET/POST /api/dealers`, `GET/PUT /api/dealers/:id`, `POST /api/dealers/:id/status`.
- **Vehicle models:** `GET/POST /api/vehicle-models`, `GET/PUT /api/vehicle-models/:id`, `GET /api/vehicle-models/candidates` (near-match suggestions — **suggests only**, §6.6), `POST /api/vehicle-models/:id/duplicate`, `POST /api/vehicle-models/:id/approve`, `POST /api/vehicle-models/:id/publish`, `POST /api/vehicle-models/:id/withdraw`.
- **Physical vehicles:** `GET/POST /api/physical-vehicles`, `GET/PUT /api/physical-vehicles/:id`, `POST /api/physical-vehicles/:id/duplicate`.
- **Dealer offers:** `GET/POST /api/dealer-offers`, `GET/PUT /api/dealer-offers/:id`, `POST /api/dealer-offers/:id/verify`, `POST /api/dealer-offers/:id/withdraw`, `POST /api/dealer-offers/:id/photos`.
- **Activity:** `GET /api/activity` (filterable by `subject_type`/`subject_id`/`action`).

**PROPOSED validation rules** (mirroring existing precedent where it exists):

- RWF amounts are integers; a representative listing price must be `> 0`, mirroring `src/routes/discovery.ts:500-502`.
- Model years are plausible integers; mileage is non-negative.
- Every enum is validated against a server-side allow-list, mirroring `parseStatus()` (`src/routes/cars.ts:32-37`) and `setReviewStatus()` (`src/db/discovery.ts:554-568`).
- URLs are `http(s)` only.
- **Unknown fields are rejected with a 400**, deliberately unlike `POST /api/cars` (`src/routes/cars.ts:40-61`).

**PROPOSED state-transition validation.** `POST` transitions validate against the state machine of §7.2 / §6.3 rather than accepting an arbitrary target, so an illegal transition (e.g. `archived → active`) is refused with a reason.

### 8.2 Admin UI plan (brief item 8) — extend, don't redesign

**VERIFIED reusable components:** hash router + `VIEWS` map (`admin.js:2576-2587`), `.view` sections (`index.html`), tab strips (`disc-tabs`, `index.html:314-323`), `settings-card` / `settings-field` / `list-stack` / `settings-status` classes, `btn-primary`/`btn-ghost`, the `api()` helper, `escapeHtml()`, `relativeDay()`.

**PROPOSED new nav items and views** — each a `<section class="view" id="view-…" hidden>` plus a `VIEWS` entry with a `load:` hook, exactly the shape of `ai: { load: () => window.__loadScrapedSites() }` (`admin.js:2583`):

| Section | View id | Primary actions | Depends on |
|---|---|---|---|
| **Dealers** | `dealers` | create/edit/deactivate, contacts, vehicle types | `dealers` |
| **Vehicle Models** | `models` | create with near-match review, approve, publish, withdraw | `vehicle_models` |
| **Physical Inventory** | `units` | create, identity (`internal_ref`), condition, duplicate review | `physical_vehicles` |
| **Dealer Offers** | `offers` | price/availability/photos, verify, withdraw, history | `dealer_offers`, `offer_photos` |
| **Duplicate Review** | `duplicates` | model-level and vehicle-level queues | both duplicate surfaces |
| **Activity History** | `activity` | search/filter events by subject and action | `activity_events` |
| **Dashboard additions** | `dashboard` | counts: stale offers, unresolved duplicates, unpublished approved models | aggregates above |

**PROPOSED — one deliberate UI constraint from §5.4:** because only one offer per (dealer, vehicle) may be `active`, the offer screen must explain the rule and offer "withdraw then re-activate" rather than surfacing a raw constraint error. Good UI here is what makes the constraint acceptable rather than annoying.

**PROPOSED copy discipline (C6, C30):** the model screen's publication panel must state, in the admin's own words, that the public listing describes **one specific vehicle offered by Derrick Motors** and does not describe every offer for the model.

---

## 9. Security and privacy analysis (brief §5F, item 10)

### 9.1 What the authorization model actually is (verified, with limits)

**VERIFIED.**

- Authorization is **Express-only**. `requireAdmin` checks a session boolean; there is no role, no scope, no ownership check (`src/middleware/require-admin.ts:3-6`).
- The session is a stateless HMAC-SHA256-signed cookie, `httpOnly`, `sameSite=lax`, `secure` when served over HTTPS (`src/middleware/stateless-session.ts`, `src/app.ts:95-104`).
- Login is rate-limited per IP (`src/routes/admin-auth.ts:29-38`) with constant-time comparison (`src/routes/admin-auth.ts:17-21`).
- **There is no row-level security in this repository.** `supabase-seed.sql` creates plain tables (`supabase-seed.sql:6-13`); no RLS policy was found anywhere. **Do not claim RLS protection exists.**

**STATEMENT OF LIMITATION (the brief explicitly asks for this).** Express authorization and database-level controls are **different layers**, and only the first exists here:

| Layer | Present? | Consequence |
|---|---|---|
| Express route gate (`requireAdmin`) | **Yes** | Protects every HTTP path through the app |
| Session integrity (HMAC, `httpOnly`) | **Yes** | Cookie cannot be forged or read by JS |
| Database-level controls (RLS, roles, column grants) | **No** | **Anyone holding the database connection string bypasses every application rule.** The app's Supabase credentials are server-side, but a direct connection — or any other client using those credentials — is unrestricted |

**RISK.** This is a real, pre-existing property of the deployment, not something this phase introduces. It becomes more significant as internal data (dealer contacts, asking prices) accumulates. **OWNER DECISION REQUIRED** — *separate from this phase* — whether to add RLS or a restricted DB role. Nothing in 1A+1B depends on it.

### 9.2 How new internal routes are protected

**PROPOSED.** Every route in §8.1 carries `requireAdmin`, applied the same way existing admin routes do. No new middleware, no new auth mechanism, no new session concept. New route families are registered in `src/app.ts` alongside the existing ones (`src/app.ts:137-149`).

### 9.3 How public endpoints are prevented from exposing internal data

**PROPOSED — the allow-list principle, applied in one direction.**

- Public responses are built from an **explicit allow-list** of `cars` fields; nothing is spread from an internal row.
- **No public route ever joins** `dealers`, `dealer_offers`, `offer_photos`, `physical_vehicles` or `activity_events`.
- The publish gate copies only safe, already-public-shaped values into the `cars` row (name, price, images, specs) and **never** dealer name, dealer contact, `asking_price`, `source_url`, `internal_ref`, or verification timestamps.
- The two existing public surfaces that must be re-checked are `GET /api/cars` (`src/routes/cars.ts:63-66`) and the pages router (`src/routes/pages.ts`). **Neither changes shape**, but both change *behaviour* in the two specific ways §6.7 names: the W1 caution field (§6.7 W1/W2) and the W2 feed filter that excludes a withdrawn listing (§S1-1a, OD-14).
- Admin-only list endpoints return internal data **only** to an authenticated session and are never cached publicly.

### 9.4 Privacy posture

**PROPOSED.**

- This phase stores **no customer data** — customers are explicitly out of scope (C12). The PII widening risk of the earlier draft therefore **does not apply to 1A+1B** and is deferred with the CRM phase.
- Dealer business data (contacts, asking prices) is commercially sensitive; it is admin-only and never exposed publicly (C4).
- **No PII or dealer contact data in logs.**
- Parameterized queries only — the driver already parameterizes throughout `src/db/discovery.ts`; new repositories follow suit.
- **Archive, never hard-delete** (§7.6), so nothing is destroyed irrecoverably.

### 9.5 Tests that prove the boundary (release-blocking)

**PROPOSED** (detailed in §11): unauthenticated access to **every** new admin route returns 401; an authenticated `GET /api/cars` payload contains **no** dealer/offer/internal field; a published listing's rendered output contains no dealer contact or `source_url`.

---

## 10. Migration, backup, recovery and Git risks (C35)

### 10.1 What is verified about schema evolution

**VERIFIED.**

- **There is no versioned migration framework.** Schema is created with `CREATE TABLE IF NOT EXISTS` via `sql.addInit` (`src/db/connection.ts:18-19`); later columns use the additive `[table, column, ddl]` list (`CHARGING_ADDITIONS`, `src/db/charging-ddl.ts:197-202`).
- **No down-migrations, no version table, no rollback tooling.** A mistake is corrected by hand.
- The Postgres path is regex-translated (§2.3) — so the DDL subset is the real constraint.
- **`supabase-seed.sql` is stale** — a committed generated artifact (`scripts/seed-supabase.ts`) containing **neither** the `discovery_*` tables **nor** `scrape_history`. Production schema is created by the app at runtime, so this file is seed/documentation only — but it is **misleading**.
- **`data/db.sqlite` is tracked** in git and is currently **modified** in the working tree.

### 10.2 Proposed migration approach

**PROPOSED.**

- **New tables only. Nothing existing is altered.** No column added to `cars` or `leads`. This keeps C18 and C21 satisfiable and makes rollback trivial.
- New DDL lives in its own module (§7.5) and is registered so both engines receive it.
- **No data migration happens in Phase 1A+1B.** Existing rows are left exactly as they are.
- Because the change is purely additive, **rollback is "stop using the new tables"**; no existing record depends on them.

### 10.3 Backup and recovery

**PROPOSED.**

- **Before implementation begins**, take a manual backup of the local SQLite file (copy, not a git operation). This is the only recovery mechanism available, given §10.1.
- **RISK:** no automated backup is evident in this repository; the production Supabase backup policy is **UNVERIFIED** and outside this repo. *Evidence needed:* the Supabase plan's backup settings, checked by the owner in the Supabase console.
- **RECOVERY LIMIT — state plainly:** because there is no migration framework and no down-migrations, an accidental destructive schema change to an **existing** table could not be rolled back by tooling. The additive-only design is the mitigation, and it is the reason the plan refuses any alteration to `cars`/`leads`.

### 10.4 Git and artifact risks — documented, not acted on (C35)

**RISK.**

1. **Stale `supabase-seed.sql`** — misleading; anyone reading it would believe the schema has no discovery or scrape history.
2. **Tracked `data/db.sqlite`** — local database changes get committed; the binary differs (it is currently modified).
3. **20 modified + 15 untracked files** uncommitted in the working tree, no unpushed commits on `main`. A `git checkout` has already destroyed uncommitted work twice in this project.

**PROPOSED recommendation (no action taken, per C35):** treat these as separate owner decisions — regenerate the seed from its generator, decide whether the DB file belongs in version control at all, and commit or stash outstanding work before the next implementation phase starts. **None of these is done here.**

### 10.5 Database compatibility summary

| Concern | SQLite (dev/test) | PostgreSQL (production) | Status |
|---|---|---|---|
| Table creation | `CREATE TABLE IF NOT EXISTS` | `IF NOT EXISTS` honoured | **VERIFIED** |
| Auto-increment PK | `INTEGER PRIMARY KEY AUTOINCREMENT` | rewritten to `SERIAL PRIMARY KEY` | **VERIFIED** |
| Timestamp default | `DEFAULT (datetime('now'))` | rewritten to `to_char(now(), …)` | **VERIFIED** |
| Indexes | `CREATE INDEX IF NOT EXISTS` | honoured | **VERIFIED** |
| **Partial unique index** | supported | supported | **VERIFIED as syntax** (shipped in `discovery-ddl.ts:129-131`); **needs a disposable-PG round trip** before relying on the §5.4 constraint |
| Composite `UNIQUE` | supported | supported | **VERIFIED** (`discovery_source_links`) |
| Foreign keys | enforced only with `PRAGMA foreign_keys=ON` | always enforced | **UNVERIFIED** pragma state; made non-load-bearing by §7.6 |
| `CHECK` / `COLLATE` / generated columns | supported | supported | **UNVERIFIED translation — do not use** |
| Tests | `:memory:`, `SKIP_MIGRATION=1` | not exercised | **VERIFIED** (`vitest.config.ts:8-27`) |

---

## 11. Phase 1A+1B implementation sequence and complexity

**PROPOSED.** Phase 1A+1B ships as **one reviewable unit**, because offers depend on models and physical inventory (the brief's §6 says so, and the dependency is real: `dealer_offers.physical_vehicle_id` and `physical_vehicles.model_id`). Within that unit the work is sequenced, and the sequence marks what can be reviewed independently.

| Step | Work | Independently reviewable? | Complexity |
|---|---|---|---|
| **S1** | **Confirm domain types and schema design.** `src/types.ts` additions; final column/index/constraint review; answer OD-1…OD-7 | **Yes — a review gate, no code** | S |
| **S2** | **DDL module.** New `crm-ddl.ts` (no imports, no side effects), both engines, additive and idempotent | **Yes** | M |
| **S3** | **Repositories and validation.** dealers, vehicle_models, physical_vehicles, dealer_offers, offer_photos; server-side allow-list validation | **Yes** | M–L |
| **S4** | **Duplicate review logic.** Model and vehicle candidate detection + resolution recording (§7.4) | **Yes** (depends on S3) | M |
| **S5** | **Activity-history writes.** `activity_events` repository + the action vocabulary + wiring into S3/S4 writes | **Yes** (review the *writes*, not yet the UI) | S–M |
| **S6** | **Protected admin APIs.** All routes of §8.1 behind `requireAdmin`, with state-transition validation | **Yes** (depends on S3–S5) | M |
| **S7** | **Admin UI.** New nav items and views (§8.2) | **Yes** | M–L |
| **S8** | **Representative-public-listing integration.** The publish gate + W1/W2 (§6.7) — **only to the extent OD-1 approves** | Partly — the gate is reviewable; the public edits need their own sign-off | S–M |
| **S9** | **Isolated tests and regression checks.** §12 in full | **Yes** | M |

**Build-together groups (recommended review boundaries):**

- **Group 1 = S1 alone** — a written design confirmation before any file changes. This is where the owner answers OD-1…OD-7.
- **Group 2 = S2 + S3 + S5** — schema, repositories and the activity write path reviewed together, because S5 is threaded through S3's writes.
- **Group 3 = S4 + S6** — duplicate review and the APIs that expose it.
- **Group 4 = S7** — admin UI.
- **Group 5 = S8 + S9** — publication plus the full test pass.

**RISK — the activity table must exist before anything logs.** `activity_events` is created in S2 even though its admin UI (the `activity` view) ships in S7, so S3's writes have somewhere to go. Creating it later would mean retro-fitting logging through code already written.

**Complexity ledger:** S1 **S** · S2 **M** · S3 **M–L** · S4 **M** · S5 **S–M** · S6 **M** · S7 **M–L** · S8 **S–M** · S9 **M** → **phase total M–L**, dominated by S3 and S7.

**Explicitly deferred (do not build):** customers, requirements, matching, follow-up tasks, dealer logins, WhatsApp automation, model-level public browsing (Option B), lead→customer linking.

---

## 12. Test plan and acceptance criteria

**VERIFIED harness.** Vitest, `environment: 'node'`, `include: ['src/tests/**/*.test.ts']`, `fileParallelism: false`, `:memory:` SQLite with `SKIP_MIGRATION=1` and empty-string overrides that hard-isolate the suite from production (`vitest.config.ts:8-27`). Authenticated agent pattern: `request.agent(createApp())` + `POST /api/admin/login` with `testpass` (`src/tests/scraped-sites.test.ts:18-22`). Each new repository gets its own `src/tests/<name>.test.ts`, following `scraped-sites.test.ts`.

**PROPOSED — the brief's required demonstrations, mapped to concrete tests.**

| # | Required demonstration (brief §7) | Test |
|---|---|---|
| 1 | Several dealers can offer vehicles of the same canonical model | Two dealers → two offers on distinct units of one model → both stored and listed; the model still yields one public listing |
| 2 | Distinct physical vehicles of the same model remain distinct | Two units, same `model_id` → two rows, distinct `internal_ref`, no merge |
| 3 | Model/variant differences flagged, not auto-merged | `Qin Plus 2023` vs `Qin Plus Plus 2023` → model candidate raised, **no** merge; a decision row written |
| 4 | Variant/trim retained for review | Create with variant/trim → both readable in the candidate view and never dropped |
| 5 | Offers retain own prices, photos, availability, verification timestamps | Create two offers → each keeps its own four values independently |
| 6 | Offer changes do not corrupt another dealer's offer | Change offer A's price → offer B's row and events unchanged; only A's history grows |
| 7 | Historical changes remain auditable | Price changed twice → two `offer_price_changed` events with correct `from`/`to`, in order |
| 8 | Duplicate **active** offers are prevented while history is preserved | Second `active` offer for the same (dealer, vehicle) refused; the withdrawn predecessor remains readable |
| 9 | A model cannot produce duplicate representative listings without an explicit decision | Publish twice → second publish returns the existing `car_id`; a second listing requires withdraw-then-republish, both logged |
| 10 | Unconfirmed/stale availability is not represented as confirmed stock | Offer with old `verified_at` → not fresh; publish refused for a stale representative; public listing shows the caution (per OD-1) |
| 11 | Internal endpoints reject unauthenticated requests | Every route in §8.1 → 401 without a session |
| 12 | Public responses expose no private dealer/offer data | `GET /api/cars` JSON contains no dealer name, dealer contact, `asking_price`, `source_url`, `internal_ref`; the published detail page likewise |
| 13 | Existing `cars`, `leads`, discovery and public catalog behaviour intact | Full existing suite green; `POST /api/leads` unchanged shape; discovery publish path untouched. **For the catalog, "intact" means the field set and every existing car's rendering; the two deliberate additions are the OD-1 caution and the OD-14 withdrawal filter (§6.8)** — so the test asserts the **shape** is unchanged and that a car with no publication record is **always returned and unchanged** |
| 14 | Tests use isolated local/in-memory databases only | Asserted by `vitest.config.ts` guards; **no test may point at production Supabase** |
| 15 | SQLite and the supported PostgreSQL path are both accounted for | DDL text asserted to contain only the §2.3 rewrite patterns; a disposable-PG round trip for the partial unique index (§10.5) before release |

**PROPOSED — release-blocking tests.** All of #1, #3, #9, #10, #11, #12, #13, #14. These are the ones where a failure means the phase must not proceed: they cover model identity (C24–C26), duplicate publication (C2), stale availability (C30/C32), the security boundary (§9), and regression of existing behaviour (C19/C21).

**PROPOSED — gate before Phase 1A+1B is approved for implementation.** Given this is a plan-only task, no test was run and **no test result is claimed here**. The gates that would apply to an eventual implementation are:

- [ ] `npx tsc --noEmit` clean
- [ ] `npm test` green, including all pre-existing tests (the suite stood at **311 tests / 23 files** as of the earlier verified run — carried forward, not re-run here)
- [ ] No change to any existing endpoint's request or response shape
- [ ] No unauthenticated access to any internal data
- [ ] The partial unique index verified on a disposable PostgreSQL instance
- [ ] Encoding and line endings intact in every touched file
- [ ] All OD-1…OD-7 answered

---

## 13. Files expected to change during a future approved implementation

**PROPOSED** — new files unless marked *(edit)*. This is the anticipated change set, not a change already made.

| Phase step | Files |
|---|---|
| S1 | *(edit)* `src/types.ts` |
| S2 | `src/db/crm-ddl.ts`; *(edit)* `src/db/connection.ts` or the barrel, to register the new DDL |
| S3 | `src/db/dealers.ts`, `src/db/vehicle-models.ts`, `src/db/physical-vehicles.ts`, `src/db/dealer-offers.ts`, `src/db/offer-photos.ts`; *(edit)* `src/db.ts` (barrel) |
| S4 | `src/services/duplicate-review.ts` |
| S5 | `src/db/activity.ts` |
| S6 | `src/routes/crm-dealers.ts`, `src/routes/crm-models.ts`, `src/routes/crm-offers.ts`, `src/routes/crm-activity.ts`; *(edit)* `src/app.ts` (register routers) |

**S6 as built — one router, not four.** The step above was written before the repositories existed. Built as a single `src/routes/crm.ts` mounted at `/api/crm`, because the five repositories share one `ValidationError` → 400 handler, one `idParam` parser and one `ACTOR` label; four files would have duplicated those four times over. The route surface is unchanged from the plan — same endpoints, same `requireAdmin` on each. `src/app.ts` registers it exactly as anticipated.

*Registration is not the gated act.* `src/app.ts` imports the **router**, and the router imports the **repositories** — but no repository imports `crm-schema.ts`, so `ensureCrmSchema()` is never reachable from boot. `src/tests/crm-boot-safety.test.ts` pins this: after `createApp()` the CRM tables do not exist, while the router is mounted. The PostgreSQL gate therefore still stands, and the tables are created only where a test imports `crm-schema.ts` explicitly (against `:memory:`).
| S7 | *(edit)* `public/admin/index.html`, `public/admin/admin.js`, `public/admin/admin.css` |
| S8 | `src/services/catalog-publish.ts`; *(edit)* `src/routes/cars.ts` (or `src/services/inventory.ts`) for the withdrawn-listing feed filter, and `public/car.html` / `public/js/main.js` / `public/js/car.js` **as OD-1 and OD-14 require** — the caution field and the withdrawn state |
| S9 | `src/tests/crm-dealers.test.ts`, `src/tests/crm-models.test.ts`, `src/tests/crm-offers.test.ts`, `src/tests/crm-duplicates.test.ts`, `src/tests/crm-activity.test.ts`, `src/tests/crm-publish.test.ts` |

**S7 as built — one CRM view with sub-tabs.** Implemented as a single `#/crm` view whose internal tabs mirror the `disc-tabs` pattern already used by EV Catalogue & Imports, rather than seven new sidebar entries. Screens: Dashboard, Dealers, Vehicle Models, Physical Vehicles, Dealer Offers, Duplicate Review, Activity History. Offer Photos is reached from an offer row rather than owning a tab. The tests the plan names under S9 are instead `src/tests/crm-repositories.test.ts`, `crm-schema.test.ts`, `crm-api.test.ts`, `crm-boot-safety.test.ts` and `crm-ui.test.ts` — grouped by layer rather than by entity, and all present.

*Two deliberate omissions in S7, both blocked rather than forgotten:*
- **Representative-photo selection (OD-5)** is not offered. Choosing which photo may be published needs either `dealer_offers.is_representative` or `vehicle_models.representative_offer_id`; neither has been chosen, so the screen shows the existing flag read-only and no selection mechanism exists.
- **No photo is ever shown as an image.** Under the approved P1 decision the bytes live in a private bucket behind short-lived signed URLs. The convention for `offer_photos.url` is still undecided, so S7 renders the stored reference as text and constructs no URL — signed or public.

> **Correction (2026-10-21, supersedes both omissions above).** Both were unblocked
> after this note was written. **OD-5 is resolved** (explicit admin choice) and
> **OD-4 is P1**: the offer-photos screen now offers the representative decision
> (`POST /offer-photos/:id/representative`, `is_representative` default 0) and a
> deliberate archive action, and it fetches a **short-lived signed URL** from
> `GET /dealer-offers/:id/photos/previews` to show a temporary preview when storage is
> configured. It still never fabricates a public URL; when storage is unconfigured the
> preview is absent and the stored reference is shown as text. Implementation evidence:
> `public/admin/admin.js` (`crmShowOfferPhotos`); routes in `src/routes/crm.ts`; tests in
> `crm-api.test.ts` (T-B4) and `storage-private.test.ts`. The remaining owner action is the
> bucket console step (`docs/STORAGE-OFFERS-BUCKET.md`).

*Verification note.* Because the schema stays unregistered, a running app has no CRM tables and `/api/crm/*` answers 500. The screens handle that as a stated condition (`crmShowGateNotice`) rather than a blank panel. Browser verification was therefore done against an **isolated** SQLite file created by `tools/crm-verify-schema.mjs`, which applies `CRM_DDL` to a temp database and refuses to run against the repo's `data/db.sqlite`. `data/db.sqlite` still holds zero CRM tables and its 10 cars.

### Step A (owner approved): link a physical vehicle to an existing website listing

**The problem it solves.** An administrator adding a car to the CRM that is *already listed on the website* had to retype it by hand, producing a second, unrelated record. The owner asked to "choose the existing one."

**What was built.** `physical_vehicles.cars_id` (`INTEGER`, nullable) links a unit to a `cars.id` that already exists. The Add/Edit physical vehicle form gains a searchable picker over the live inventory; choosing a row stores the id. The vehicle list shows the linked listing's name beside the unit.

**What was deliberately NOT built, and why.** The owner also asked to create a *new* website listing from the CRM. That is the S8 publish gate, which had been blocked by **OD-1** (caution wording and `cars.status` values) and **OD-14** (the withdrawn state). Both are now **resolved (§S1-11)** and Step B is unblocked and specified. Nothing in Step A writes, creates, edits, publishes or unpublishes a `cars` row, and no retail price reaches the CRM.

Two properties make this safe, and both are pinned by tests:

- **Read-only over `cars`.** The only route that touches the inventory is `GET /api/crm/listings`, which reads through `cachedCars()`. `crm-api.test.ts` asserts that recording a link leaves `GET /api/cars` byte-identical.
- **The link is a soft reference, not a foreign key.** `cars` is a JSON-document table with no stable row shape to reference, so `cars_id` is a deliberate plain integer, and `carsId` is never written back to `cars`.

**Additive migration.** `CRM_ADDITIONS` gained its first entry — `['physical_vehicles', 'cars_id', 'INTEGER']` — so a database that already created the CRM tables gains the column without a rewrite. It is the mechanism M-1 anticipated. `crm-schema.test.ts` now asserts the list is exactly that one additive entry, that it targets a CRM table and never a public one, and that each entry carries no `NOT NULL` or `DEFAULT` (an existing row must survive the `ALTER`). `tools/crm-verify-schema.mjs` applies `CRM_ADDITIONS` too, so the verification database takes the same upgrade path as a deployment.

**Prices are omitted from `/api/crm/listings` on purpose.** A `cars` price is the public retail price; an offer's `asking_price` is what a dealer asks. Returning both on one screen invites someone to treat one as the other, which C31 and OD-7 exist to prevent.

**Verified end to end** against an isolated SQLite server (`tools/verify-server.mjs`), driven through the real HTTP API by `tools/probe-step-a.mjs`: a unit was linked, read back, unlinked and re-linked; `0`, `-1` and `1.5` were each rejected with 400; `GET /api/cars` was byte-identical before and after; and the link appears in the append-only activity log.

### Step B (READY — OD-1 and OD-14 resolved)

The owner also asked the CRM to **create a new website listing**. That is the S8 publish gate. It was blocked until two decisions were made together; both are now **resolved in §S1-11**:

- **OD-1 → Option 1A** — `cars.status` keeps its current values; the availability caution is **derived at read time** and added to the payload as one optional field (never stored on `cars`).
- **OD-14 → Option W-A** — a withdrawn listing is kept (never deleted, `status` never written) and **excluded from the catalog feed**, while `/car/:id` still resolves and renders a "no longer offered" state.

**Step B is now unblocked and specified** (§S1-11 "Consequence for Step B / S8"): the publish gate creates **at most one** `cars` row per `vehicle_models` row, records `published_car_id`, writes through the `cars` **repository** (never through `POST /api/cars`, which silently drops unknown fields), copies the price from `vehicle_models.retail_price_rwf` (never `asking_price`), and refuses unless the price is `> 0`. The two public-code additions — the derived caution field and the withdrawal feed filter — are the entire, bounded public cost, and both are strictly additive for cars that have no publication record.

Nothing in Step A writes, creates, edits, publishes or unpublishes a `cars` row, and no retail price reaches the CRM.



**Never touched by this plan (verified list):** `public/js/site.js`, `GET /api/cars`' response **shape**, `POST /api/leads`, `GET /api/leads`, `src/db/schema.ts` (`cars`/`leads` definitions), all `discovery_*` behaviour, all existing routes and their contracts, `src/services/discovery/sync.ts`'s existing publish path, `supabase-seed.sql`, `data/db.sqlite`.

**One qualification on "response shape" — and it is deliberate.** "Shape" means the **field set**, which does not change. It does **not** mean the payload is byte-identical: the W1 caution field (OD-1) and the withdrawn-listing feed filter (OD-14) both change what `GET /api/cars` returns, and the second is unavoidable because C31 forbids a `cars.status` write and C18 forbids a schema change (§S1-1a). Listing `GET /api/cars`' shape as untouched is therefore correct **only** for the field set. Treating it as "the endpoint is untouched" would be wrong, and §6.8's rollout table now carries that as an explicit row.

**Note on the `data/db.sqlite` entry:** no test or runtime step in this plan writes that file. Tests use `:memory:`. Any local run of `npm run dev` creates new tables in whatever DB `DB_PATH` points at — which is exactly why §10.3 mandates an isolated path and a backup first.

---

## 14. Risks register

**RISK.**

| # | Risk | Severity | Mitigation in this plan |
|---|---|---|---|
| 1 | **Silent field dropout** — `POST /api/cars` drops unknown fields (`src/routes/cars.ts:40-52`) | High | The publish gate writes via the **repository**, not the route (§6.8); new CRM routes **reject** unknown fields |
| 2 | **No migration framework** — additive-only, no down-migrations (§10.1) | High | New tables only; nothing existing altered; manual DB backup first (§10.3) |
| 3 | **DDL translation subset** — only three rewrites verified; partial unique index needs a PG check (§10.5) | High | Restrict to the verified subset; disposable-PG round trip before release |
| 4 | **No RLS** — a direct DB connection bypasses all app rules (§9.1) | High | Admin-only routes; RLS raised as a separate owner decision |
| 5 | **Over-merging models / false splits** (C25/C26) | High | **No unique model key**; candidate review; no automatic merge anywhere |
| 6 | **Stale or misleading public listing** (C6/C30/C32) | High | Derived staleness; mandatory caution sentence; publication blocked for stale representatives |
| 7 | **Two publish paths may both create a public row for one real car** (§6.8) | Medium | Accepted limitation, stated not solved; flagged for the owner |
| 8 | **Manual edits desynchronise a published listing** (`PUT /api/cars/:id`) | Medium | Linkage recorded and surfaced; manual reconciliation |
| 9 | **Partial unique index blocks a second active offer** with a raw error feel | Medium | UI explains the rule and offers withdraw-then-activate (§8.2) |
| 10 | **Cross-write inconsistency** if an activity event fails while a column update succeeds (§7.2) | Medium | **VERIFIED solved** — one `sql.tx()` per mutation, with `ROLLBACK` on throw (`src/db/base.ts:31-32`, `src/db/sqlite-driver.ts:92-116`) |
| 11 | **Tracked, modified `data/db.sqlite`; stale `supabase-seed.sql`; large uncommitted batch** (§10.4) | Medium | Documented; owner decisions, no action taken |
| 12 | **`PRAGMA foreign_keys` state** — **VERIFIED ON** for SQLite (`src/db/sqlite-driver.ts:50`); PostgreSQL always enforces | Low | Also made non-load-bearing by archive-never-delete (§7.6) |
| 13 | **W1/W2 touch the highest-traffic public surface** (§6.7) | Medium | Additive only; explicit regression test (#13) |
| 14 | **Offer photos placed in a public bucket are discloseable** — verified for both existing buckets (§S1-4a) | High | **Withdrawn recommendation**; OD-4 must be answered (P1 private bucket recommended); no photo is stored until it is |
| 15 | **Withdrawal has no data lever** — C31 forbids a status write, C18 forbids a schema change, so the public read path must change (§S1-1a) | High | **OD-14**, recommended W-A; §6.8 carries the read-path cost explicitly rather than denying it |

**Additions in the reconciliation pass:** risks **14** (offer-photo disclosure — a privacy failure, not a display choice) and **15** (the withdrawal contradiction). Both are recorded as corrections in §16.4 and indexed in §S1-10.

---

## 15. Verified versus assumed

**VERIFIED (repository evidence, with paths):** stack and build (`src/app.ts`, `package.json`); the single-driver/two-engine abstraction and its three rewrite patterns (`src/db/driver.ts:21-32`); `sql.addInit` schema creation (`src/db/connection.ts:18-19`); additive `[table, column, ddl]` lists (`src/db/charging-ddl.ts:197-202`); partial indexes already shipped (`src/db/discovery-ddl.ts:129-131`); composite `UNIQUE` in `discovery_source_links`; `requireAdmin` as the entire auth model (`src/middleware/require-admin.ts:3-6`); stateless HMAC session (`src/middleware/stateless-session.ts`); no RLS anywhere (`supabase-seed.sql:6-13`); `cars`/`leads`/`scrape_history` definitions (`src/db/schema.ts:11-21`); `POST /api/cars` field whitelist and silent drop (`src/routes/cars.ts:40-61`); public catalog renders one card per row (`public/js/main.js:181-210, 229-233`) and one detail page per row (`src/routes/pages.ts:30`); `publishVehicle` as the sole `cars` writer in discovery and its refusal/idempotency rules (`src/services/discovery/sync.ts:846, 853-924`); dedupe flag-never-merge (`src/services/discovery/dedupe.ts:6-25, 144-248`); `discovery_decisions` scope (`src/db/discovery-ddl.ts:193-203`); three-price separation (`src/db/discovery-ddl.ts:80-86`); pull-based cron only (`src/routes/cron.ts:17-62`); test isolation (`vitest.config.ts:8-27`); admin UI router and reusable components (`public/admin/admin.js:2576-2587`, `public/admin/index.html:55-64, 314-323`); `cars.status` values (`src/types.ts:62`, `src/routes/cars.ts:14`); stale `supabase-seed.sql`; tracked and modified `data/db.sqlite`.

**ASSUMPTION (not proven):** that "one active offer per (dealer, vehicle)" is the right grain (§5.4); that a 30-day staleness window is appropriate (OD-6); that the admin will select representative photos explicitly (OD-5); that the partial unique index translates cleanly to the production PostgreSQL instance (§10.5); that **P1** is the photo-storage design the owner will choose (OD-4); that **W-A** is the withdrawal shape the owner will choose (OD-14). *(The earlier "RWF minor units = RWF" assumption is withdrawn — OD-7 is now whole RWF integers on verified evidence, §S1-2.)*

**UNVERIFIED — evidence needed before relying on it:**

| Item | Evidence required |
|---|---|
| Partial unique index on the production engine | A round trip against a disposable PostgreSQL instance |
| Supabase backup policy | Owner checks the project's backup settings in the Supabase console |
| Live production behaviour | `derickmotors.rw` does not resolve from this environment; production state is unverifiable here |
| Whether a private bucket can be created and read back with the current `service_role` credential | A round trip against the Supabase console/project once OD-4 is answered |

**Earlier UNVERIFIED items now closed (§S1-5):** transaction support in the driver (`src/db/base.ts:31-32`, `src/db/sqlite-driver.ts:92-116`) and `PRAGMA foreign_keys` (`src/db/sqlite-driver.ts:50`). Both were resolved during S1 and are no longer open.

**No repository finding in this document is invented.** Where something could not be checked, it is labelled UNVERIFIED with the evidence that would settle it.

---

## 16. Outstanding decisions and approval checklist

### 16.1 Outstanding decisions that block safe implementation

**OWNER DECISION REQUIRED.** Each decision states the exact question, the available options, the recommendation (where repository evidence supports one), the business and technical trade-offs, and the consequence of delaying it. **No assumption here is an approved decision.**

---

**OD-1 — How does an unconfirmed / stale representative listing render publicly?**

- **Question.** C31 forbids adding or changing `cars.status` values; C30 requires cautious wording when availability is unconfirmed. These two cannot both hold with today's `cars` fields. How should the public listing express "availability not recently confirmed"?
- **Options.** **1A** — keep the existing status values and carry the sentence *"Contact Derrick Motors to confirm availability."* on the listing. **1B** — map a stale listing onto the *existing* `reserved` value. **1C** — add a new **non-status** text field on the `cars` row for the availability note. **Relax C30** — do not show staleness publicly at all.
- **Recommendation.** **1A.** It is the minimum that satisfies C30 while keeping `cars.status` semantically untouched (C31).
- **Trade-offs.** 1A needs a payload field plus a render hook in `car.html`/`main.js` (W1/W2) — the highest-traffic public surface. 1B also needs public edits *and* misrepresents `reserved`, so it is not recommended. 1C separates publication from availability most cleanly (C32) but adds a field to the `cars` payload. Relaxing C30 means a stale offer is shown as if live — the one outcome the brief explicitly forbids.
- **Consequence of delay.** **S2 is blocked**, because the DDL must know whether a caution field is part of the publication payload. Publication of any stale offer cannot be made honest, so 1F cannot start.
- **Evidence.** `cars.status` is exactly `available | reserved | sold` (`src/types.ts:62`, `src/routes/cars.ts:14, 32-37`). Detail page is `/car/:id` → `car.html` (`src/routes/pages.ts:30`).

---

**OD-2 — Is the duplicate-review queue blocking or advisory? — ✅ RESOLVED: Option A, blocking on publication only.**

- **Question.** When a model/vehicle is flagged as a potential duplicate, does the flag stop work?
- **Options.** Fully blocking; fully advisory; **blocking only for publication**.
- **DECISION (owner, 2026-10-21).** **Option A — blocking on publication only.** Users may
  create and manage records normally (dealers, models, units, offers, photos), but **publication
  is blocked while duplicate review is unresolved**. Advisory everywhere else.
- **Implemented.** `isPublicationBlocked()` returns true only when a duplicate link has no
  recorded decision; a `distinct` decision clears the link. `publishModel()` refuses with 409
  "Resolve the duplicate review before publishing". No behaviour change is needed.
- **Trade-offs.** Fully blocking stalls admin work on a flag that may be wrong — and since identity is explicitly *not* provable (C25), that would be unjustifiable. Fully advisory risks a flagged duplicate reaching the public site.
- **Evidence.** The existing subsystem already gates publication on an unresolved duplicate: `if (row.duplicate_of_id != null && row.duplicate_decision == null) return { ok: false, error: 'Resolve the duplicate review before publishing' }` (`src/services/discovery/sync.ts:868-870`).

---

**OD-3 — Reuse `dedupe.ts` by adaptation, or write a small parallel scorer?**

- **Question.** Should the new subsystem reuse the existing duplicate logic or have its own?
- **Options.** Adapt `dedupe.ts` to a shared, entity-agnostic form; **write a small parallel scorer** in a new service; share one implementation behind an interface.
- **Recommendation.** **A small parallel scorer** (`src/services/duplicate-review.ts`).
- **Trade-offs.** `dedupe.ts` is typed against `DiscoveredCandidate` / `DedupeExisting` (`src/services/discovery/dedupe.ts:42`), i.e. discovery-shaped (including `batteryCapacityKwh`). Reusing it wholesale couples CRM code to the discovery model and risks breaking discovery when either side changes. A parallel scorer duplicates a small amount of logic — an honest cost — but keeps the subsystems independent.
- **Consequence of delay.** S4 cannot start.
- **Evidence.** `dedupe.ts` confidence ladder and its `sameVariant` logic (`src/services/discovery/dedupe.ts:171-214`); identity index on `(make, model, model_year, variant)` (`src/db/discovery-ddl.ts:121-122`).

---

**OD-4 — Where do offer photos live, given that both existing buckets are public? — ⏸ OWNER DECISION REQUIRED (P1); application side already built to P1.**

- **Question.** Which storage backs `offer_photos.url`, now that it is verified that a photo placed in either existing bucket is publicly readable by anyone holding its URL?
- **Options.** **P1** — a new **private** `offers` bucket plus short-lived signed URLs for admin viewing and a deliberate **copy** into the public bucket at publish time. **P2** — store only external URLs; the deployment stores no bytes. **P3** — keep the old recommendation, accept that offer photos are public by URL, and amend C4.
- **Recommendation.** **P1.** It is the only option that satisfies the privacy requirement while keeping the admin workflow usable.
- **WHAT IS ALREADY DONE (P1 shape, application side).** The photo repository is built to P1 already: it stores an **opaque private reference** and nothing else. It never builds a URL, never uploads, never signs and never copies (`src/db/offer-photos.ts:9-30`); `url` is "returned as stored, uninterpreted" (`:47-49`); and no photo is publishable until an admin promotes it (OD-5). **So no confidential photo can be made public by the code that exists today** — the privacy property holds by construction, not by policy.
- **WHAT STILL NEEDS THE OWNER (the entire remaining gap).** Two things, both infrastructure/console, neither of which can be done from this checkout:
  1. **Create the private `offers` bucket** in the Supabase project (a console action). Until it exists, there is nowhere to upload an offer photo, so offer photos cannot be stored at all — which is safe, just not yet useful.
  2. **Decide the publish-time copy path** (OD-13 note applies): the gate does not yet copy a chosen photo into the public `cars` bucket, because the destination bucket is the subject of this decision.
- **Code this unlocks (not yet written, deliberately).** One signed-URL function in the shared `src/lib/storage.ts` (`createSignedUrl`), an `'offer'` member on `UploadPurpose`, and the publish-time copy in the gate. ~1 function plus a small branch; no new dependency (`@supabase/supabase-js` already exposes `createSignedUrl`).
- **Consequence of delay.** **Offer photos cannot be stored in production** (no bucket), so the photo half of a listing stays empty. **Publication of a model, the price, and the availability caution are unaffected** — they do not depend on photos. This is therefore a limitation, not a blocker, for the rest of activation.
- **Evidence.** `README.md:203-207` (*"`cars` … **public**, since the website loads photos straight from the CDN URL"*); `src/lib/storage.ts:34` (`OBJECT_RE` matches only `/object/public/`), `:53` (bucket chosen by prefix), `:58` (returns the public URL); a real public URL in stored data (`supabase-seed.sql:190`); `src/db/offer-photos.ts:9-30` (the P1 shape already implemented); **zero** matches repo-wide for `createSignedUrl`, `signedUrl`, `getPublicUrl`, `.download(`. Full analysis in **§S1-4a–S1-4b**.
- **⚠ This entry supersedes the earlier recommendation**, which is verified to breach the privacy requirement. Recorded in **§S1-10**.

---

**OD-5 — Is the representative photo chosen explicitly by the admin? — ✅ RESOLVED: explicit choice.**

- **Question.** Does a published listing inherit the representative offer's photos automatically, or does the admin choose which photos may go public?
- **Options.** **Explicit admin choice per published listing**; automatic inheritance from the representative offer.
- **DECISION: explicit choice. Implemented.** `offer_photos.is_representative` is `0` by default and is **not** an input to `offerPhotos.add()` (`src/db/offer-photos.ts:82-101`), so a photo is internal by construction. `setRepresentative()` is the only path that can promote one, and `representativeFor(offerId)` reads only promoted, non-archived photos. There is **no inheritance path at all** — nothing reads a representative offer's photos into a listing.
- **Trade-offs.** One more admin step; in exchange, no photo reaches the public site without a deliberate decision.
- **Consequence of delay.** *(Resolved — no longer blocking.)*
- **Evidence.** `src/db/offer-photos.ts:82-101` (add never sets the flag), `:178-195` (the only promotion path, logged as `representative_photos_set`), `:120-128` (`representativeFor`); `src/tests/crm-repositories.test.ts` ("offer photos are private until explicitly chosen").

---

**OD-6 — What staleness window, in days, makes an offer "unconfirmed"? — ✅ RESOLVED: 30 days, named constant.**

- **Question.** After how many days without `verified_at` does an offer become stale for public purposes?
- **Options.** A single global window (chosen: 30 days); per-dealer windows; per-vehicle-type windows.
- **DECISION: 30 days, as the named constant `DEFAULT_STALE_AFTER_DAYS`. Implemented.** It is declared once (`src/db/dealer-offers.ts:110`), is the default of `isFresh()` and `stale()`, and flows through to the public caution via `availabilityNoteFor(carId, staleAfterDays = DEFAULT_STALE_AFTER_DAYS)`.
- **Trade-offs.** Too long shows stale stock as live and breaches C30; too short produces constant false alarms and admin churn. A named constant keeps it auditable and adjustable without a schema change. **Changing it later is a one-line edit, not a migration.**
- **Consequence of delay.** *(Resolved — no longer blocking.)*
- **Evidence.** `src/db/dealer-offers.ts:110` (the constant), `:191-192` (`verified_at IS NULL` counts as stale — never verified is never fresh), `:432-446` (`isFresh`/`stale`), `src/services/crm-publish.ts:295-308` (the caution reads it), and a pinned test in `src/tests/crm-api.test.ts` (Step B: derived caution).

---

**OD-7 — Money representation.**

- **Question.** Are prices stored as whole RWF integers, or in minor units?
- **Options.** **Whole RWF integers**; minor units (×100).
- **Recommendation.** **Whole RWF integers, and validate integrality server-side in the new routes.** *(Corrected by Annex S1: the earlier draft proposed minor units and was wrong — see §16.4.)*
- **Trade-offs.** RWF has no subdivision, and the existing catalog already treats `price` as a whole number: it is divided nowhere, formatted with three different formatters, and multiplied directly by the financing engine. Minor units would require a divisor in all of those. The cost is that a decimal price must be *rejected* rather than stored.
- **Consequence of delay.** S3 cannot define any price column, and the publish gate cannot write `cars.price`.
- **Evidence.** `price: Number(price) || 0` with no integrality check (`src/routes/cars.ts:101`); `DM.fmtPrice` uses whole numbers (`public/js/site.js:56-58`); filters compare raw numbers (`public/js/main.js:147-149`); financing multiplies directly (`public/js/site.js:117`); the publish gate copies `row.retail_price_rwf` wholesale (`src/services/discovery/sync.ts:899`).

---

**OD-8 — Is "one active offer per (dealer, vehicle)" the right grain?**

- **Question.** Should a dealer be prevented from having two simultaneously active offers for the same physical vehicle?
- **Options.** **Yes — enforce with a partial unique index**; no constraint at all; a plain `UNIQUE` on `(dealer_id, physical_vehicle_id)`.
- **Recommendation.** **Yes**, via `CREATE UNIQUE INDEX … WHERE status = 'active'`.
- **Trade-offs.** A plain `UNIQUE` would forbid the second row *ever* and destroy history, so it is not an option. No constraint at all permits two ambiguous live offers for one car. The partial index allows history to accumulate while preventing the ambiguity. The cost: an admin cannot activate a second offer without explicitly withdrawing the first — intentional, but the UI must say so.
- **Consequence of delay.** S2 cannot write the index, and duplicate active offers become possible.
- **Evidence.** The partial-index form already ships and passes the translator untouched: `CREATE UNIQUE INDEX IF NOT EXISTS idx_discovered_vehicles_external ON discovered_vehicles (source_key, external_id) WHERE external_id IS NOT NULL` (`src/db/discovery-ddl.ts:129-131`), and `engineSql()` rewrites only three patterns (`src/db/driver.ts:21-27`).

---

**OD-9 — Cross-subsystem publication collision.**

- **Question.** If a discovered vehicle and a canonical model describe the same real car, two public `cars` rows can appear. Is that acceptable?
- **Options.** **Accept as a stated limitation**; build manual reconciliation; attempt automatic reconciliation.
- **Recommendation.** **Accept and document.** The two subsystems record different things by design, and automatic reconciliation would risk merging records the brief forbids merging automatically.
- **Trade-offs.** Two public rows for one car is confusing but not misleading in the sense C5/C6 prohibit. Automatic reconciliation would violate the no-auto-merge rule.
- **Consequence of delay.** None for S2 — the limitation is already documented in §6.8 and does not block any step.
- **Evidence.** `publishVehicle()` is currently documented as the only function in the subsystem that writes to `cars` (`src/services/discovery/sync.ts:846`); this phase adds a second, separate gate.

---

**OD-10 — Add RLS and/or a reduced-privilege database role?**

- **Question.** Should database-level access controls be added for the new internal tables?
- **Options.** **Defer**; add RLS alone; add **RLS plus a non-`service_role` application role**.
- **Recommendation.** **Defer out of 1A+1B.** If pursued, scope it as RLS **plus** a reduced-privilege application role, as a separately approved piece of work.
- **Trade-offs.** **RLS alone would be a false sense of protection:** this application connects with a `service_role` key, which bypasses RLS by design. A meaningful control therefore also requires changing the application's production credential — a production change well outside this phase.
- **Consequence of delay.** A real, **pre-existing** exposure remains: anyone holding the database connection string bypasses every application rule (§9.1). Delaying does not worsen it; the exposure exists today.
- **Evidence.** Zero matches for any RLS statement across all `.ts`/`.sql`/`.json` files; plain tables in `supabase-seed.sql:6-13`; `service_role` key used for storage (`src/lib/storage.ts:46-50`).

---

**OD-11 — Git and artifact hygiene.**

- **Question.** Regenerate `supabase-seed.sql`, untrack `data/db.sqlite`, and commit the outstanding working-tree batch?
- **Options.** **Do all three as separate housekeeping**; do none; do a subset.
- **Recommendation.** **Do all three, as a separate task** — not in this documentation-only step.
- **Trade-offs.** Housekeeping is unrelated to the plan and touching it here would blur the change set. But the risk of leaving it is real: uncommitted work has already been lost twice in this project.
- **Consequence of delay.** The seed stays misleading, local DB changes remain committable, and uncommitted work remains vulnerable.
- **Evidence.** `supabase-seed.sql` contains neither `discovery_*` nor `scrape_history`; `data/db.sqlite` is tracked and currently modified.

---

**OD-12 — Is withdrawal expressible without changing `cars.status`?**

- **Question.** C31 forbids a status change, but a withdrawn listing needs a public state. Is it acceptable that the authoritative withdrawn state lives on `vehicle_models.publication_status` while the `cars` row is **excluded from the catalog feed** but kept, and its `status` is never written? (The mechanism is §S1-1a; **OD-14** decides the exact read-path shape.)
- **Options.** **Accept the split**; change `cars.status` (a separate decision, contradicting C31); leave withdrawn listings publicly live.
- **Recommendation.** **Accept the split.** It keeps C31 intact, keeps the public `/car/:id` URL resolving, and loses no record.
- **Trade-offs.** The public URL still resolves and shows a withdrawn state, so no link breaks — but the withdrawn state is not queryable from `cars` alone. Leaving the listing live is the only alternative to a status change, and it would present a withdrawn offer as available.
- **Consequence of delay.** S8 cannot design withdrawal; 1F cannot ship.
- **Evidence.** §S1-1; `cars.status` values are fixed (`src/types.ts:62`, `src/routes/cars.ts:14`).

---

**OD-13 — Must a withdrawn listing's photos be purgeable?**

- **Question.** If a dealer withdraws consent for their photos, must the images be deleted, or is removal from the feed enough?
- **Options.** **Defer** (feed removal only); add a deliberate `removeStoredImages()` purge action.
- **Recommendation.** **Defer.** §7.6 archives rather than deletes.
- **Trade-offs.** De-listing removes an image from the page but does not revoke a direct URL. A purge action is the only true removal, and it is a small, well-supported change when needed. **Interaction with OD-4:** under **P1** only the public copy made at publish time is exposed this way; the private original stays private.
- **Consequence of delay.** A third party holding the URL can still fetch a photo whose use was withdrawn. No step is blocked.
- **Evidence.** `removeStoredImages()` / `isOwnedImage()` exist and are safe to call (`src/lib/storage.ts:71-75, 119-136`), but nothing in this phase calls them.

---

**OD-14 🆕 — How is a withdrawal expressed publicly, given C31 and C18 close every data lever?**

- **Question.** C31 forbids a `cars.status` change and C18 forbids a `cars` schema change. A withdrawn listing must nevertheless leave the public catalog without losing its record or breaking `/car/:id`. Where does the exclusion happen?
- **Options.** **W-A** — exclude the row from the **catalog feed** while `/car/:id` still resolves and renders an explicit "no longer offered" state (**recommended**). **W-B** — exclude it everywhere and let `/car/:id` 404. **W-C** — withdraw C31 for this purpose and write `cars.status='sold'` on withdrawal. **W-D** — accept that withdrawal is not publicly expressible in 1A+1B and ship publication without it.
- **Recommendation.** **W-A.**
- **Trade-offs.** W-A satisfies C7, OD-12 and C30/C32 simultaneously, at the cost of one server-side exclusion plus a withdrawn-state render in `public/js/car.js`. W-B is less code and breaks a promise the plan makes twice (§6.8 risk 5, OD-12). W-C is a one-line change that would state something false — the vehicle is not sold. W-D is no code and drops a confirmed requirement (C7).
- **Consequence of delay.** **S8 cannot be designed** — the publish gate, the feed filter and the detail-page state are one unit of work — and §12 test 13 ("existing catalog behaviour preserved") cannot be written, because what must be preserved depends on this answer.
- **Evidence.** `GET /api/cars` returns every row unfiltered (`src/routes/cars.ts:63-66`); `cachedCars()` is a whole-table memo with no predicate (`src/services/inventory.ts:6-9`); the only public filter is client-side and hides only `sold` (`public/js/main.js:68-69`, `public/js/contact.js:36`); the detail page reads the same payload (`public/js/car.js:134-139`). Full analysis in **§S1-1a**.
- **Decide together with OD-1:** both ask how a public listing expresses a state `cars.status` cannot hold, and both are answered by the same W1/W2 work.

### 16.2 Approval checklist

Approving this plan would authorise **only** the following, and nothing else:

- [ ] Accept the **domain model and schema** (§5), including **no unique model key** and the candidate-review approach (C25/C26).
- [ ] Accept **`internal_ref` as the only vehicle identifier**, with `vin` optional (§5.2).
- [ ] Accept the **partial unique index** for one active offer per (dealer, vehicle), and the **OD-8** grain.
- [ ] Accept the **offer lifecycle and its six statuses** (§7.2), including append-only history via `activity_events`.
- [ ] Accept **`activity_events`** as a general, append-only, soft-subject log created in this phase (§7.3).
- [ ] Accept **flag-never-merge** duplicate review at both model and vehicle level, with **no physical merge** in this phase (§7.4).
- [x] Accept **Option 1A** for the representative public listing (§6.5) — **resolved, §S1-11** — and therefore accept the **W1/W2** public edits it implies (§6.7).
- [ ] Accept that **`cars` and `leads` schemas are not modified**, that no data is migrated, and that `cars.status` is not changed (C18, C21, C31).
- [ ] Accept the **admin-only API surface** and validation rules, including **rejecting unknown fields** (§8.1).
- [ ] Accept the **admin UI extension approach** — new nav views reusing existing components, no redesign (§8.2).
- [ ] Accept the **security posture and its stated limitation**: Express-only authorization, **no RLS**, archive-never-delete, no public exposure (§9).
- [ ] Accept the **sequence and review groups** (§11) and the **release-blocking tests** (§12).
- [ ] Acknowledge the **risks register** (§14), particularly risks 1–6.
- [ ] **Answer OD-4 (corrected)** — the offer-photo storage design, now that both existing buckets are verified public (§S1-4b): ☐ P1 private bucket + signed URLs ☐ P2 external URLs only ☐ P3 accept public and amend C4. **Application side is already built to P1** (`src/db/offer-photos.ts` stores an opaque private reference and never builds a URL); only the private-bucket console action and the signed-URL/copy code remain.
- [x] **OD-14 — RESOLVED (W-A)** — how a withdrawal is expressed publicly, given C31 and C18 close every data lever (§S1-1a, §S1-11): feed filter excluding the row from the catalog while `/car/:id` still resolves and renders a "no longer offered" state.
- [x] **OD-5 — RESOLVED** — representative photos are an explicit admin choice; `offer_photos.is_representative` defaults to 0 and only `setRepresentative()` promotes. Implemented.
- [x] **OD-6 — RESOLVED** — staleness window is **30 days** as `DEFAULT_STALE_AFTER_DAYS`. Implemented.
- [ ] Answer **OD-7, OD-8** …, or explicitly defer each. (**OD-1 ✅ 1A**, **OD-2 ✅ Option A (blocking on publication only)**, **OD-3 ✅ parallel scorer**, **OD-5 ✅**, **OD-6 ✅**, **OD-14 ✅ W-A** are resolved — §S1-11 and §16.1.)
- [ ] Confirm **no existing endpoint, `cars`/`leads` schema, or public page behaviour** is modified — apart from the **additive** W1/W2 caution field and the **withdrawal feed filter** that OD-1 (1A) and OD-14 (W-A) require (§S1-1a, §S1-11).
- [ ] **Authorise Phase 1A+1B to begin**, starting with **S1 (design confirmation) only**.

### 16.3 Precise approval required to begin

**Implementation must not start until the owner explicitly approves this completed plan and authorises Phase 1A+1B — and the first authorisation is for step S1 alone**, which changes no application code and produces only a confirmed design plus answers to OD-1…**OD-14**. Steps S2 onward each require the plan to remain approved and their review group to be signed off in sequence (§11). Absent that, no file outside this document may be changed.

### 16.4 Correction record

**This revision corrects internal inconsistencies between the main plan and Annex S1, and between Annex S1 and the verified code.** Recorded here rather than silently fixed, because a plan that contradicts itself is worse than one that is merely incomplete.

| # | Where | Was | Now | Why |
|---|---|---|---|---|
| 1 | §5.5 (money), §16.1 OD-7 | "integer minor units (RWF has no subdivision, so minor units = RWF)" — which is self-contradictory, since minor units *are* a subdivision | **Whole RWF integers**, and the new routes reject non-integers | Annex S1 §S1-2 verified that `cars.price` is already a whole-RWF number divided nowhere, formatted by three separate formatters, and multiplied directly by the financing engine. Minor units would require a divisor in all of them |
| 2 | §16.1 | Listed OD-1…OD-11 only | Added **OD-12** and **OD-13**, which Annex S1 raised, and rebuilt every entry with question, options, recommendation, trade-offs and consequence-of-delay | The brief requires each unresolved decision to state all five; a bare bullet list did not |
| 3 | §5.5 (photos), §S1-4, §16.1 OD-4, §S1-6, §S1-8, §16.2 | **Recommended storing offer photos in the existing `cars` bucket** | **Withdrawn.** The bucket is verified **public** (`README.md:203-207`; `src/lib/storage.ts:34, 58`; a real `/object/public/…` URL in `supabase-seed.sql:190`), and there is no signed-URL capability anywhere, so hiding a photo in the UI does not make its URL private. Replacement design **P1** (private bucket + signed URLs) is recommended in **§S1-4b** | The old recommendation **breached C4**. Storing confidential dealer photos in a public bucket is a disclosure, not a display choice. This is a privacy correction, not a preference |
| 4 | §5.6 (diagram), §6.2, §6.3 step 5, §6.7 W2, §6.8 risks/rollout | Claimed the public API contract stays **unchanged** *and* that a withdrawal is expressed by "de-listing via status/visibility" | **Reconciled in §S1-1a**: the API *shape* is unchanged but its *contents* must change, because C31 forbids a `cars.status` write and C18 forbids a schema change, leaving **no data lever at all**. The exclusion can only happen in code — recorded as new decision **OD-14** (recommended **W-A**: filter the feed, keep `/car/:id` resolving) | The two statements could not both hold. "status/visibility" named mechanisms the same document forbids. Evidence: `src/routes/cars.ts:63-66` returns every row unfiltered; `src/services/inventory.ts:6-9`; the only public filter is client-side and hides only `sold` (`public/js/main.js:68-69`) |

**Also added in this revision, per the brief's §4:** the four-attribute public rule (price / photos / **condition** / availability) in §6.4, the explicit rollout-preservation table in §6.8, the reconciliation index in **§S1-10**, and **OD-14**.

---

## Change record for this revision

**Changed file: `docs/PHASE1-PLAN.md` only.**

- Narrowed the document from an all-phases plan to **Phase 1A+1B scope**, per the brief's §4 and §6.
- Added **§3 Confirmed business decisions (C1–C35)** and closed the previously open questions against them (§3.1), with the remaining open items reissued as **OD-1…OD-11** (§3.2, §16.1).
- **Removed the uniqueness constraint on the model key** and replaced it with advisory candidate keys, per C25/C26 (§5.1) — the most material design change from the previous draft.
- Justified the **partial unique index** for duplicate active offers, per C29 (§5.4, OD-8).
- Added the **entity-relationship diagram** the brief's §5A requires (§5.6).
- Rewrote the public-listing section to **state plainly that the current catalog does not support model-level browsing**, and to itemise the actual work required (W1–W5) rather than claiming the frontend is untouched (C8, §6).
- Added the **offer lifecycle state machine**, six statuses, and the price/availability audit rules the brief's §5C requires (§7.2).
- Added the **duplicate-review section** distinguishing model-level from vehicle-level duplication, per §5D (§7.4).
- Added the **Express-vs-database authorization limitation** explicitly, per §5F (§9.1).
- Added the **DDL compatibility table** and the UNVERIFIED list, per §5E (§10.5, §15).
- Removed customers, requirements, matching and follow-up tasks from scope; retained them as **documented future dependencies** (§4.3).
- Added the **risks register** (§14) and the **verified-vs-unverified** statement (§15).
- **Latest revision:** rebuilt §16.1 with question / options / recommendation / trade-offs / consequence-of-delay for every decision, added **OD-12** and **OD-13**, corrected the money representation in §5.5 and OD-7 to **whole RWF integers** (it contradicted Annex S1), and added the four-attribute public rule (**including condition**) in §6.4 and the rollout-preservation table in §6.8. See **§16.4 Correction record**.
- **Reconciliation pass (this revision):** corrected **OD-4** — the offer-photo recommendation to reuse the `cars` bucket is **withdrawn**, because the bucket is verified **public** (`README.md:203-207`, `src/lib/storage.ts:34, 58`); a private-bucket design (**P1**) is now recommended (§S1-4a–S1-4c). Reconciled the **withdrawal** contradiction: `cars.status` cannot change (C31) and the `cars` schema cannot change (C18), so no data lever exists and the public read path must change — mechanism in **§S1-1a**, recorded as new decision **OD-14**. Both corrections are indexed in **§S1-10**.

---

# Annex S1 — Design confirmation

**Step S1 of Phase 1A+1B.** This annex answers the seven questions posed for design confirmation. It changes **no application code, database, config, package, seed file or other document**. Nothing beyond `docs/PHASE1-PLAN.md` was touched.

**Scope of this step:** resolve or explicitly flag every blocking design question so that **S2 (the DDL module) can be authorised**. No table, column, route, test or UI is created here.

**Two previously UNVERIFIED items are now VERIFIED** by reading the code during this step: the driver **does** expose transactions (§S1-5), and the SQLite driver **does** enable foreign keys (§S1-5). Both change a mitigation from "maybe" to "yes", and are recorded as corrections in §S1-8.

---

## S1-1. Updating and withdrawing a representative listing without changing `cars.status`, losing a record, or breaking a public URL

**The three constraints, restated so the design can be checked against them:**

| Constraint | Source | What it forbids |
|---|---|---|
| `cars.status` is not changed | C31 | No new status value, no repurposing of `available`/`reserved`/`sold` |
| No record is lost | C7, §7.6 | No deletion of a model, offer, unit, or the `cars` row |
| No existing public URL breaks | §6.8 risk 5 | `/car/:id` for a previously published listing must keep resolving |

**VERIFIED — the current behaviour these must respect.** `cars.status` today is exactly `available | reserved | sold` (`src/types.ts:62`, `src/routes/cars.ts:14`), defaulted to `'available'` by the publish path (`src/services/discovery/sync.ts:906`). The public detail page is `/car/:id` → `car.html` (`src/routes/pages.ts:30`), and the card links to it (`public/js/main.js:192`). **A hard-deleted `cars` row would 404 that URL**, so deletion is not available as a withdrawal mechanism.

**PROPOSED — withdrawal is a `vehicle_models` state change, never a `cars` deletion.**

The mechanism rests on one separation: **`vehicle_models.publication_status` is the publication record; `cars` is the rendered output.** Withdrawal moves the model's own status and then excludes its `cars` row from the catalog feed **in code** — never by writing the row's `status` (C31) and never via a schema field (C18). The exact requirement, and the alternatives, are in **§S1-1a**. In order:

| Step | Action | Effect on `cars` row | Effect on `/car/:id` |
|---|---|---|---|
| **Publish** | `publication_status` `APPROVED → PUBLISHED`; create one `cars` row; store `published_car_id` | Row created, `status='available'` (existing value, unchanged) | Resolves; listing is live |
| **Update** | Edit the **same** `cars` row in place | Same row id; fields refreshed | Resolves; content updated. **No second URL is ever created** |
| **Stale** | Derived only (§6.5) — no write to `cars.status` | Row unchanged; the caution is rendered | Resolves; shows the caution |
| **Withdraw** | `publication_status → WITHDRAWN`, `withdrawn_at`/`withdrawn_reason` set | **Row is kept.** Its `status` is untouched; the listing is removed from public *listing surfaces* by removing it from the catalog feed, not by changing its status | **Still resolves** — the detail page loads and renders an explicit "no longer offered" state |
| **Archive** | `review_status → ARCHIVED`; `archived_at` | Row retained, unreferenced by the catalog feed | Still resolves, as above |

**Why the withdraw step is expressed as "removed from the feed" and not as a status write.** `GET /api/cars` (`src/routes/cars.ts:63-66`) is served through an inventory cache with `invalidateCarCache()` (used by the publish path at `src/services/discovery/sync.ts:923`). Excluding a withdrawn listing from that feed is a **filter in the existing read path**, which is a public-code change and therefore lands in **W2** (§6.7), not in the schema. **This is the one place where the withdrawal design and the public-code question meet, and it is why OD-1's answer determines how withdrawal renders.** If the owner wants zero public change, withdrawal cannot be expressed publicly at all and the listing would remain visible — which would be worse than the alternative. Stated plainly rather than hidden.

**RISK — a withdrawn listing still reachable by direct URL.** A customer holding `/car/:id` sees a page for a vehicle no longer offered. *Mitigation:* the explicit withdrawn state on the detail page (W2). *Accepted alternative:* let it render normally — rejected, because it would present a withdrawn offer as live, contradicting C30/C32.

**RISK — no `cars.status` value can express withdrawal, and C31 forbids adding one.** *Consequence made explicit:* **withdrawal is not fully expressible in the `cars` table alone.** The authoritative withdrawn state lives on `vehicle_models.publication_status`; the `cars` row is removed from the feed. This satisfies C31 literally while keeping the public URL alive and the record intact. **If the owner would rather have a real public status, that is a `cars.status` change and needs a separate decision — it is OD-1's sibling, recorded as OD-12 below.**

---

## S1-1a. RECONCILED — the exact withdrawal mechanism, and the public-code cost it carries

**The contradiction this section resolves.** §6.2 and §6.8 stated that "`GET /api/cars`, `main.js` and `car.html` keep their existing contract, so there is no response-shape change", while §6.3 and §S1-1 proposed withdrawing a listing without changing `cars.status`. **Both statements cannot be held at full strength at once.** If the row is kept, its `status` is unchanged, and the schema cannot change, then the existing reader has no way to know the listing was withdrawn — it would render a withdrawn offer as live, which is the outcome C30/C32 forbid. Something in the public path must therefore change. This section names exactly what, so the plan stops asserting "nothing changes" while requiring a change.

**VERIFIED — why a data-only exclusion is impossible, in three steps.**

1. **`GET /api/cars` returns every row, with no filter at all.** `carsRouter.get('/')` is `const cars = await db.cars.all(); res.json({ cars: cars.map(withFinancingSummary) })` (`src/routes/cars.ts:63-66`). There is no `WHERE`, no status predicate, no visibility column.
2. **The cache in front of it is not a filter either.** `cachedCars()` is `if (carCache === null) carCache = await db.cars.all()` (`src/services/inventory.ts:6-9`) — a whole-table memo, invalidated by `invalidateCarCache()` (`:11-13`). Excluding a row from it is *not* something a status write could achieve while C31 stands.
3. **What actually filters today is client-side, and only one value.** `public/js/main.js:68-69` does `cars = all.filter(function (c) { return c.status !== 'sold' && DM.isEligibleEV(c); })`, and `public/js/contact.js:36` repeats the same rule. **`sold` is the only status the public feed hides.**

**Therefore the two levers that remain, and neither is data-only:**

| Lever | What it would take | Why it is not available here |
|---|---|---|
| Mark the row so the existing filter hides it | Write `status='sold'` on withdrawal | **Forbidden by C31** — and it would be a lie: the vehicle is not sold, merely no longer offered by Derrick Motors |
| Add a column the reader consults | A `cars` schema change | **Forbidden by C18** |

**PROPOSED — the mechanism that is left, stated concretely.**

- **A withdrawal decision lives on `vehicle_models.publication_status = 'WITHDRAWN'`** (§5.2) — the authoritative state, exactly as §S1-1 says.
- **The exclusion is applied where the payload is built**, i.e. inside the `GET /api/cars` handler (`src/routes/cars.ts:63-66`) or in the `cachedCars()` memo (`src/services/inventory.ts:6-9`), by consulting the publication record for `cars` rows that carry a `published_car_id`. A row with no publication record — **every car that exists today** — is unaffected and is always returned.
- **This is one server-side change and it covers both public surfaces**, because the grid and the detail page read the *same* endpoint: `main.js` filters the payload (`:68-69`) and `car.js` does `fetch('/api/cars')` then `cars.find(...)` (`public/js/car.js:134-139`). Excluding the row from the payload means `car.js` falls through to `showMissing()` — **which is the wrong outcome**: `/car/:id` would stop resolving, contradicting §6.8 risk 5 and OD-12's whole premise.
- **Therefore the detail page needs its own path, and this is the honest cost.** Two coherent options:
  - **W-A (recommended).** Exclude the withdrawn row from the **catalog feed only**, and keep a second, explicit lookup so `/car/:id` **still resolves** and renders a "no longer offered" state. This is the only shape that satisfies C7 (no record lost), keeps the URL alive (OD-12), and does not present a withdrawn offer as live (C30/C32). It is a real `car.js` change plus a small server-side lookup — **W1/W2**.
  - **W-B.** Exclude it everywhere and accept that `/car/:id` 404s for a withdrawn listing. **Contradicts OD-12 and §6.8 risk 5**, and is listed only to show the trade-off is understood.

**RECONCILIATION — what the earlier statements should now read.**

| Earlier statement | Where | Corrected to |
|---|---|---|
| "`GET /api/cars`, `main.js` and `car.html` keep their existing contract, so there is no response-shape change" | §6.2 | **"No response-shape change."** The field set is identical; the *contents* change for withdrawn listings only. Shape and contents were being conflated |
| "nothing existing changes" / every row marked **Unchanged** | §6.8 | **Every existing car is unaffected.** A *future withdrawal* is the sole case requiring a read-path change; §6.8 now carries that as an explicit row and a risk |
| "removes or de-lists the public row" | §6.3, step 5 | **Removed from the catalog feed; the row is kept and its `status` is not written** |
| "withdrawal de-lists via status/visibility" | §6.8 risk 5 (before this pass) | **"status/visibility" was wrong** — C31 rules out status and C18 rules out a visibility column. The only lever is code |

**OWNER DECISION REQUIRED — OD-14.** This is a *new* decision, surfaced by reconciling the two statements above.

- **Question.** Because C31 and C18 leave no data lever for withdrawal, the public read path must change for a withdrawal to be expressible. Which shape is acceptable?
- **Options.** **W-A** — keep the row out of the catalog feed while `/car/:id` still resolves and shows an explicit "no longer offered" state (**recommended**; satisfies C7, OD-12, C30/C32). **W-B** — remove it everywhere, letting `/car/:id` 404 (**contradicts OD-12**). **W-C** — withdraw the C31 constraint for this purpose and write `cars.status='sold'` on withdrawal (**a separate decision, and it would misstate the vehicle as sold**). **W-D** — accept that withdrawal is not publicly expressible in 1A+1B and ship publication without it (**breaks C7**).
- **Recommendation.** **W-A.**
- **Trade-offs.** W-A is the only option that keeps every constraint intact, and its cost is one server-side exclusion plus a withdrawn-state render in `car.js`. W-B is less code and breaks a promise the plan makes twice. W-C is one line and states something false. W-D is no code and drops a confirmed requirement.
- **Consequence of delay.** **S8 cannot be designed** — the publish gate, the feed filter and the detail-page state are one unit of work — and §12 test 13 ("existing catalog behaviour preserved") cannot be written, because what is preserved depends on this answer.
- **Evidence.** `src/routes/cars.ts:63-66`; `src/services/inventory.ts:6-9`; `public/js/main.js:68-69`; `public/js/contact.js:36`; `public/js/car.js:134-139`.

**Why this belongs to OD-1's family and not to a new phase.** OD-1 asks how *unconfirmed* availability renders; OD-14 asks how *withdrawal* renders. Both are the same underlying question — "how does a public listing express a state that `cars.status` cannot hold?" — and both are answered by the same W1/W2 work. **They should be decided together.**

---


## S1-2. How `cars.price` is computed today, and the exact mapping to `dealer_offers.asking_price` and the public listing price

**VERIFIED — the exhaustive price path.** `price` is not formatted or derived anywhere on the server. It is a raw number:

- **Write (create):** `price: Number(price) || 0`, guarded by `if (!name || !category || !price)` returning 400 (`src/routes/cars.ts:70-72, 101`). So the route rejects `0`, `''`, `null` and `NaN`, but **any positive number passes and there is no validation that it is an integer.**
- **Write (update):** `if (body.price !== undefined) updated.price = Number(body.price) || 0` (`src/routes/cars.ts:132`). **An invalid price here silently becomes `0`** — a second instance of the silent-dropping pattern already flagged as risk 1.
- **Write (publish from discovery):** `price: row.retail_price_rwf` (`src/services/discovery/sync.ts:899`), which is guarded upstream by `if (!row.retail_price_rwf || row.retail_price_rwf <= 0)` (`src/services/discovery/sync.ts:876-878`).
- **Read/filter/sort:** `Number(c.price) || 0` in the filter (`public/js/main.js:147-149`) and a raw numeric subtraction for sorting (`public/js/main.js:163-164`).
- **Read/display:** three **different** formatters exist for the same value, and they disagree:
  - `DM.fmtPrice` (`public/js/site.js:56-58`) — `Number(n) || 0`, thousands separated with **dots** (`1.250.000`) — used on the public card, detail page, contact form and WhatsApp deep links.
  - `formatRWF` (`public/admin/admin.js:41-42`) — `'RWF ' + Number(price || 0).toLocaleString('en-US')` — thousands separated with **commas** — used in admin tables and reports.
  - `formatPrice` (`public/widget.js:198`) — a third implementation in the chat widget.

**VERIFIED conclusion.** `cars.price` is **a plain JS number in whole RWF, stored inside the car's JSON document** (the `cars` table is `(id, data TEXT)` — `src/db/schema.ts:12`). There is **no currency column, no minor-unit convention, and no server-side validation of integrality.**

**PROPOSED — the mapping, stated explicitly.**

| Field | Meaning | Unit | Source of truth |
|---|---|---|---|
| `dealer_offers.asking_price` | What **that dealer** is asking for **that physical vehicle** | whole RWF integer, `NULL` = not provided | The offer row |
| `vehicle_models.retail_price_rwf` (**new**) | The **Derrick Motors listing price** for the model — the number that reaches the public site | whole RWF integer, `NULL` = not set | The model row |
| `cars.price` | The value written to the public record **at publish time** | whole RWF integer | **Copied from `vehicle_models.retail_price_rwf`** |

**The three rules that follow:**

1. **`asking_price` never reaches `cars.price`.** A dealer's asking price is internal (C4) and is not a Derrick Motors offer. This mirrors the existing three-price separation, where only an explicit admin call writes `retail_price_rwf` (`src/db/discovery.ts:579-586`, `src/routes/discovery.ts:490-528`).
2. **The public listing price is the admin-set `retail_price_rwf` on the model**, copied verbatim into `cars.price`. Same guard shape as the discovery path: refuse unless `> 0` (`src/services/discovery/sync.ts:876-878`).
3. **Whole RWF integers, with no minor-unit scaling.** This **resolves OD-7** — and the reason is now evidence-based rather than assumed: the existing catalog already treats `price` as a whole-RWF number and divides nothing (`public/js/site.js:56-58`, `public/js/main.js:147-149`), and the financing engine multiplies it directly (`Math.round(price * 0.10)` — `public/js/site.js:117`). Introducing minor units would require a divisor everywhere, including in three separate formatters. **Recommendation: whole RWF integers, and validate integrality server-side in the new routes** (which the existing `cars` route does not do).

**RISK — decimal prices silently truncate.** Today `price: 1250000.5` is accepted by `POST /api/cars` and stored as-is; `fmtPrice` renders it `1.250.000,5`-ish via `Number()`. *Mitigation:* the new routes **reject non-integers** with a 400 rather than coercing. This is an improvement confined to new routes and changes no existing behaviour.

**RISK — `cars.price` can drift from `retail_price_rwf` after publication.** `PUT /api/cars/:id` (`src/routes/cars.ts:120-132`) lets an admin edit the price directly with no link back to the model. *Mitigation:* record `published_car_id` and show the linkage; reconciliation is manual. Already risk 8 in §14; **not solvable by schema alone** and needs an OD if enforcement is wanted.

---

## S1-3. Security recommendation for admin-only routes, database access and RLS

**VERIFIED — what exists, and what does not.**

- `requireAdmin` (`src/middleware/require-admin.ts:3-6`) is a session-boolean check and is the **entire** authorization model. There is no role, scope or ownership concept.
- The session is a stateless HMAC-SHA256 cookie, `httpOnly`, `sameSite=lax`, `secure` over HTTPS (`src/middleware/stateless-session.ts`, `src/app.ts:95-104`).
- Login is per-IP rate-limited (`src/routes/admin-auth.ts:29-38`) with constant-time comparison (`src/routes/admin-auth.ts:17-21`).
- **VERIFIED — there is no RLS anywhere in this repository.** A case-insensitive search for `ROW LEVEL SECURITY`, `ENABLE RLS`, `CREATE POLICY` and `ALTER TABLE … RLS` across all `.ts`, `.sql` and `.json` files returned **zero matches**. `supabase-seed.sql:6-13` creates plain tables.
- **VERIFIED — production uses a `service_role` key for storage** (`src/lib/storage.ts:46-50`, `SUPABASE_SERVICE_ROLE_KEY`). In Supabase, the `service_role` key **bypasses RLS by design**, so even if policies were added they would not constrain this application's own connection. This is a material fact about the deployment, not a criticism of the code.

**The honest limitation, stated because the brief asks for it.**

`requireAdmin` protects the **HTTP surface**. It does **not** protect the **database**. Anything that can open the database connection — the application's own credentials, a stolen credential, a console session, or any script holding the connection string — reads and writes every table with no application rule applied. The application's security boundary is therefore exactly as strong as the secrecy of the database credential, and no stronger.

**PROPOSED — recommendations, ordered by cost and effect.**

| # | Recommendation | Cost | Effect | In this phase? |
|---|---|---|---|---|
| **R1** | **Every new route carries `requireAdmin`.** No exception, no "internal only" route | Trivial | Closes the HTTP surface | **Yes — §8.1, enforced by test 11** |
| **R2** | **Public responses built from an explicit allow-list.** Never spread an internal row into a public payload; never join dealer/offer tables in a public route | Low | Prevents accidental disclosure through the one channel that is genuinely public | **Yes — §9.3** |
| **R3** | **No internal data in logs.** Do not log dealer contacts, asking prices, `source_url`, or any future customer data | Low | Reduces credential/data leakage via log aggregation | **Yes — §9.4** |
| **R4** | **Never expose the admin session holder as a weak identity.** Because there is one shared password, `activity_events.actor` is a *label*, not an authenticated principal — so the log is an audit aid, **not non-repudiation** | None (a documentation stance) | Prevents the log being over-trusted | **Yes — §7.3, stated** |
| **R5** | **Add database-level controls (RLS policies, and/or a dedicated non-`service_role` role with column/page grants) for the new internal tables.** Note the `service_role` caveat above: policies only bind *other* clients unless the app's own role changes too | **High** — a DB change plus a credential change, on production | The only control that survives a direct database connection | **No — separate decision, OD-10** |
| **R6** | **Publish-time scrubbing is a positive allow-list, not a deny-list.** The publish gate copies named safe fields into `cars`; it never copies "everything except X" | Low | Deny-lists fail open as new fields appear; allow-lists fail closed | **Yes — §6.3, §9.3** |
| **R7** | **Rate-limit the new admin mutation routes** reusing `consumeRateLimit` (`src/lib/rate-limit.ts`), as login already does | Low | Bounds automated abuse from a hijacked session | **Yes — recommended for §8.1** |

**Recommendation on R5, recorded as the plan's position:** adding RLS is **worthwhile but out of scope for 1A+1B**, and it must be scoped honestly — because the app connects with `service_role`, RLS alone would not constrain this application and would create a **false sense of protection**. A meaningful R5 is really "RLS **plus** a reduced-privilege application role", which is a credential change to production and therefore a discrete, separately-approved piece of work. **Do not claim RLS protection exists** — it does not, and the plan does not.

---

## S1-4. The photo-storage decision, its Vercel/Supabase Storage consequences, and the privacy correction

**VERIFIED — the storage abstraction that already exists.** `src/lib/storage.ts` is a two-mode store chosen at runtime by `storageConfigured()` (`src/lib/storage.ts:27-32`), which is true when `SUPABASE_URL` **and** `SUPABASE_SERVICE_ROLE_KEY` are both set:

- **Supabase Storage mode** — `remote().upload()` picks the bucket by filename prefix: `hero` for names starting `hero-`, otherwise **`cars`** (`src/lib/storage.ts:53`), and returns a public URL. Uploaded with `upsert: false` (line 56), so a name collision errors rather than overwrites.
- **Local disk mode** — writes to `UPLOAD_DIR`/`HERO_UPLOAD_DIR` and returns `/images/cars/…` or `/images/hero/…` (lines 97-101).

**VERIFIED — the critical design decision already made in the codebase, and why it must be copied.** `storeUpload()` **refuses to silently fall back to ephemeral disk when Supabase is configured** (lines 89-95). The in-repo comment states the reason exactly: falling back to the serverless `/tmp` would *"hand back a URL that 404s on the next cold start"*. The same reasoning at line 892-894 of the publish path is even more directly relevant — **only a copy this deployment holds may be shown publicly** (`publicImages = row.images_stored ? images : []`), so a third-party source URL never enters the public gallery.

### S1-4a. VERIFIED — the `cars` bucket is PUBLIC, so a photo URL in it is NOT private

**This corrects OD-4 in the previous revision. The earlier draft recommended storing offer photos in the existing `cars` bucket while simultaneously requiring dealer offers and their photos to remain private. Those two requirements cannot both hold. The recommendation was wrong.**

**Repository evidence, three independent confirmations:**

1. **The README states the bucket is public, and says why.** *"Storage → **New bucket** twice: `cars` (private? no — **public**, since the website loads photos straight from the CDN URL) and `hero`. Bucket names are hard-coded, do not rename them."* (`README.md:203-207`).
2. **The returned URL is the `/object/public/` form.** `remote().upload()` returns `${url}/storage/v1/object/public/${bucket}/${name}` (`src/lib/storage.ts:58`). That is Supabase's **public object** URL path, which serves bytes to anyone without authentication.
3. **The URL parser only recognises the public form.** `OBJECT_RE = /\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/` (`src/lib/storage.ts:34`) — the storage layer has no concept of a private object at all.
4. **A live stored example confirms the shape in real data.** `supabase-seed.sql:190` contains real `cars.image`/`cars.gallery` values of the form `https://<ref>.supabase.co/storage/v1/object/public/cars/car-<ts>-<rand>.jpg`.

**And there is no signed-URL capability anywhere.** A repository-wide search for `createSignedUrl`, `signedUrl`, `getPublicUrl` and `.download(` across all `.ts` and `.js` files returned **zero matches**. The storage client is only ever used for `upload` and `remove` (`src/lib/storage.ts:52-65`).

**The conclusion, stated without hedging:**

> **An offer photo placed in the `cars` bucket is publicly readable by anyone who has or guesses its URL, whether or not the site displays it.** Hiding a photo from the public UI removes the *link*, not the *access*. The URL is a bearer credential on a public CDN: it cannot be un-shared, and it will be indexed if it ever appears anywhere public. Storing dealer-supplied offer photos there therefore **violates the privacy requirement** that dealer offers and their photos remain private.

**RISK — the specific failure this creates.** An admin previews a dealer's offer photo while reviewing it. The image loads from a public URL. If that URL is ever leaked — through a page, a log, browser history, a screenshot, a referrer header, or simply an unguessable-but-shared link — the photo is permanently public with **no revocation path short of deletion** (which §7.6 forbids). For a dealer who supplied photos in confidence, that is a real disclosure.

**Why the `hero` bucket is not an escape.** It is created the same way in the same instruction (`README.md:205-207`) and the upload path returns the same `/object/public/` URL for it (`src/lib/storage.ts:53, 58`). **Both existing buckets are public.** Simply choosing the other one solves nothing.

### S1-4b. PROPOSED — a private-storage design that satisfies the requirement

**Two viable designs. The recommendation depends on one infrastructure decision, which is the owner's to make.**

**Design P1 — private bucket + signed URLs (recommended if privacy is required in production).**

- A **new bucket** (e.g. `offers`) created as **private** in Supabase. This is a console action by the owner, not application code.
- Offer photos upload there, and are **never** addressed by a public URL.
- Admins view them through **short-lived signed URLs** (`createSignedUrl`), generated server-side on demand for an authenticated admin session and never persisted in a database column.
- The publish gate, to place a photo on a *representative listing*, first **copies** the chosen photo into the **public** `cars` bucket — so the public asset is a deliberate, separate copy, and the internal original stays private.
- **Requires:** extending `UploadPurpose` with an `'offer'` member and adding a signed-URL code path to `src/lib/storage.ts` (a change to a **shared module**, ~1 new function). **No new dependency** — `@supabase/supabase-js` is already imported and already exposes `createSignedUrl`.
- **Trade-offs.** Two buckets to provision and keep correct; signed URLs expire, so any cached reference breaks (which is the intended behaviour); the public copy is a second object to reason about. In exchange, the privacy requirement is actually met, and it is the only design here that survives a leaked URL.

**Design P2 — no deployment storage for offer photos; external URLs only.**

- `offer_photos.url` stores only a **URL the admin already has** (the dealer's own listing page, a document link). The deployment stores **no bytes**.
- Admins view such photos in a **new tab** to the external URL, accepting that the URL is outside our control.
- **Requires:** no storage module change at all. Smallest implementation.
- **Trade-offs.** Nothing to leak *from our storage* — but the photo's privacy is then entirely whatever the third party's access model is, which we neither control nor can verify. If a dealer sends photos directly to Derrick Motors (rather than hosting them), this design **cannot store them at all**, which defeats the workflow. Honest, but likely too limited.

**Design P3 — accept public storage, and say so plainly (not recommended).**

- Keep the previous recommendation, but record explicitly that offer photos are **public by URL** and constrain what may be stored there: no photos a dealer supplied in confidence, and no photos of anything Derrick Motors is not permitted to publish.
- **Trade-offs.** Zero implementation work — but it **fails the privacy requirement** and would need the owner to amend C4. Listed for completeness because it is a real option, not a viable one.

**RECOMMENDATION: Design P1.** It is the only design that satisfies the stated requirement while keeping the admin workflow usable. It costs one new function in a shared module and one console action, with no new dependency.

**OWNER DECISION REQUIRED — this replaces the old OD-4, and it is now blocking.**

- **Question.** Which storage design handles offer photos, given that **both existing buckets are public**?
- **Options.** **P1** private bucket + signed URLs + a deliberate public copy at publish time; **P2** external URLs only, no bytes stored; **P3** accept public storage and amend C4.
- **Recommendation.** **P1.**
- **Consequence of delay.** **S3 cannot define `offer_photos` handling** — the column's meaning differs per design (a private object name vs. an external URL) — and the C6 photo rule has no mechanism. The previous OD-4 answer **must not be carried forward**: it is verified to breach the privacy requirement.

**A related consequence for a design already proposed elsewhere.** The **local-disk** mode is *not* public: files written to `UPLOAD_DIR` are served by Express static mounts (`src/app.ts:109-116`), whose exposure is a routing decision rather than a bucket setting. **PROPOSED:** treat local-dev offer photos as private by **not** mounting them publicly, and treat the exposure question as belonging to the storage design above rather than to the filesystem.

**What this changes elsewhere in this document.** §5.5's photo note, the OD-4 row in the S1-6 decision table, §S1-8's unknown list, §16.1's OD-4 entry and the §16.2 checklist all carried the old recommendation. All are reconciled in **§S1-10**.

### S1-4c. The Vercel/Supabase consequences, re-expressed for whichever design is chosen

**Vercel/Supabase consequences, stated plainly.**

| Consequence | Detail | Handling |
|---|---|---|
| **Local disk is not durable on Vercel** | Serverless filesystems are ephemeral; `/tmp` is per-instance | Already handled — `storeUpload` refuses the silent fallback |
| **A Supabase outage must surface, not silently degrade** | The existing code deliberately throws so the admin sees the problem (lines 89-95) | New code follows the same behaviour; do **not** add a fallback |
| **Bucket must exist** | Upload fails if the bucket is absent or the key is wrong | Operational prerequisite, not code; the error is already surfaced to the admin. **Under P1 this becomes two buckets** (public `cars`, private `offers`) |
| **Deletes are best-effort** | `removeStoredImage` never throws on a missing file (`src/lib/storage.ts:119-132`) | Fine — and unused in this phase, since §7.6 archives rather than deletes |
| **Public URLs are CDN-backed** | Fast and stable | Also means a photo in a **public** bucket remains fetchable by anyone who has the URL. **Mitigation under P1:** offer photos never live in a public bucket at all, so this row stops applying to them; under P2 there are no stored bytes; under P3 it is unmitigated |
| **Signed URLs expire** | *New, applies to P1 only* | Intended: an admin's image link stops working when the session-scoped URL lapses, so a shared link is not a durable grant. The cost is that any cached reference must be refreshed rather than reused |

**RISK — a withdrawn listing's photos stay reachable by direct URL.** *Accepted for 1A+1B*, because §7.6 forbids hard deletes. **If the owner needs a true purge** (e.g. a dealer withdraws consent for their photos), that is a deliberate `removeStoredImages()` call and belongs in a separately-approved step — recorded as **OD-13**. **Note the interaction with OD-4:** under **P1** this risk applies only to a photo that was deliberately copied into the public bucket at publish time; the private original is unaffected. Under **P3** it applies to everything.

---

## S1-5. The partial unique index, offer history, and keeping database writes and `activity_events` consistent

**VERIFIED — the two facts that were UNVERIFIED in the last revision, now settled.**

1. **The driver DOES expose transactions.** `SqlDriver.tx<T>(fn)` is part of the driver interface (`src/db/base.ts:31-32`), documented as *"Runs `fn` inside a transaction; nested repository calls join it."* The SQLite implementation queues and serialises transactions (`src/db/sqlite-driver.ts:92-116`): it chains onto `this.queue`, issues `BEGIN`, runs `fn`, then `COMMIT`, with `ROLLBACK` on throw (lines 101-116).
2. **The SQLite driver DOES enable foreign keys.** `PRAGMA foreign_keys = ON` is executed as an init task (`src/db/sqlite-driver.ts:50`). SQLite defaults this **off**, so this explicit call is what makes FK enforcement real.

Both corrections remove a caveat from the previous draft: **the consistency mitigation can be transactional, and FK behaviour is defined.**

**Why the partial unique index — the justification the brief asks for.**

**VERIFIED — the exact SQL already ships and passes through the translator untouched.** `src/db/discovery-ddl.ts:129-131` uses the form:

```sql
CREATE INDEX IF NOT EXISTS idx_x ON some_table (cols) WHERE <predicate>;
```

`engineSql()` rewrites only three patterns and leaves everything else verbatim (`src/db/driver.ts:21-27`), so a partial index reaches both engines exactly as written. **PostgreSQL supports partial indexes natively** (`CREATE UNIQUE INDEX … WHERE …`). **`CREATE UNIQUE INDEX` with `WHERE` is therefore the right tool here** — and it is the *only* way to express the required rule, because:

| Requirement | Why a plain `UNIQUE (dealer_id, physical_vehicle_id)` fails it |
|---|---|
| Many offers per (dealer, vehicle) over time | A plain unique constraint forbids the **second** row ever — destroying history (C29) |
| Only one *active* offer per (dealer, vehicle) | A plain constraint cannot express "only among `status='active'`" |
| History must accumulate | Only a predicate-limited constraint lets non-active rows pile up |

So the rule is: `UNIQUE (dealer_id, physical_vehicle_id) WHERE status = 'active'`. Rows that are `draft`, `pending_verification`, `unavailable`, `withdrawn` or `archived` are outside the predicate and do not collide. **This is a real business rule — "a dealer cannot simultaneously have two live offers for the same car" — not a convenience constraint, and it is the justification C29 requests.**

**PROPOSED — how offer history is preserved (three mechanisms, layered).**

1. **Append-only transitions, not overwrites.** A price change or withdrawal does not mutate history: the `activity_events` row records `from`/`to`, and re-offering creates a **new** `dealer_offers` row linked by `superseded_by_id`.
2. **Row-level supersession chain.** `superseded_by_id → dealer_offers.id` makes "this offer replaced that one" queryable without parsing JSON.
3. **The event log is the durable record.** Because §7.6 never deletes, old rows remain readable after archival.

**PROPOSED — consistency between the state change and its event, now with a verified mechanism.**

**The rule: one `sql.tx()` per mutation.** The state change and its `activity_events` insert happen inside a single transaction, so neither can survive without the other.

```
await sql.tx(async () => {
  await dealerOffers.update(id, { asking_price: next });   // the change
  await activityEvents.add({                                // the audit record
    subject_type: 'dealer_offer', subject_id: id,
    actor, action: 'offer_price_changed',
    detail_json: JSON.stringify({ from, to, currency })
  });
});
```

**VERIFIED properties of this approach, from the implementation:** `BEGIN`/`COMMIT` with `ROLLBACK` on throw (`src/db/sqlite-driver.ts:101-116`); transactions are **serialised through `this.queue`** (lines 92-99), so concurrent mutations cannot interleave a partial write; and nested repository calls **join** the outer transaction (`src/db/base.ts:31-32`), so a repository method that itself calls `tx()` does not open a second one.

**RISK — historical inconsistency already in the table before this phase.** If a mutation ever ran outside a transaction (or a transaction was interrupted), a row could exist whose event is missing. *Mitigation:* the transaction makes this unreachable **for all writes going forward**; pre-existing rows are unaffected because the new tables are new. **Not solvable retroactively and not needed** — there is no prior data in the new tables.

**RISK — the partial unique index will surface as a raw database error if the admin does not withdraw first.** *Mitigation:* the admin UI states the rule and offers withdraw-then-activate (§8.2), and the route catches the constraint violation and returns a clear 409 rather than a 500. **PROPOSED:** map it explicitly, because a raw SQLite/PostgreSQL error string in an HTTP response is both unhelpful and mildly information-leaking.

**RISK — PostgreSQL translation of the partial index is reasoned and partially evidenced, but not yet executed against a live PostgreSQL instance.** *Status update:* the concern that `engineSql()` cannot translate the predicate is **withdrawn** — it does not need to. Verified in the repository:

- `engineSql()` (`src/db/driver.ts:21-27`) rewrites **only** `INTEGER PRIMARY KEY AUTOINCREMENT`, `datetime('now')` defaults and `REAL`. It never touches a predicate, which is correct: a `WHERE` clause on a `CREATE [UNIQUE] INDEX` is standard PostgreSQL (a *partial index*), not a SQLite-only construct.
- The **same construct is already live against production PostgreSQL**: `DISCOVERY_DDL` declares `CREATE UNIQUE INDEX IF NOT EXISTS idx_discovered_vehicles_external … WHERE external_id IS NOT NULL` (`src/db/discovery-ddl.ts:129-131`), and `CHARGING_DDL` declares the same at `charging-ddl.ts:95`. Both flow through the identical `engineSql()` path and are deployed. The CRM index differs **only in its predicate** (`WHERE status = 'active'`), so it carries no new PostgreSQL-language risk.
- `src/tests/crm-schema.test.ts` now also asserts, against `engineSql('postgres', CRM_DDL)`, that the index name and its `WHERE status = 'active';` predicate survive translation **byte for byte**, so the rule cannot silently weaken into a full unique index.

*Residual, and the reason registration stays gated:* no statement in this repo has been executed against a **real PostgreSQL server during this phase**. The remaining gate is an **execution round trip** (create the tables, insert two `active` offers for one pair and see the second rejected, insert history alongside) against a disposable PostgreSQL instance. This is a **release gate for enabling `ensureCrmSchema()`**, not a blocker for the schema or the Step B code, both of which are complete and tested on SQLite. **No PostgreSQL instance is reachable from this environment** (`psql`/`pg_ctl`/`postgres`/`docker` all absent; nothing on `127.0.0.1:5432`), so this step is executed by the owner on a disposable instance before activation.

---

## S1-6. Decision table — OD-1 through OD-14

| OD | Question | Recommendation | Why | Risk if unresolved / wrong | What it changes | Decision required |
|---|---|---|---|---|---|---|
| **OD-1** ✅ **RESOLVED (1A)** | How does an unconfirmed/stale listing render publicly, given C31 forbids a `cars.status` change? | **Option 1A** — keep existing status values; carry the mandatory sentence *"Contact Derrick Motors to confirm availability."* on the listing (**decided — §S1-11**) | Minimum change that satisfies C30; keeps `cars.status` semantically untouched (C31) | Without it, staleness cannot be shown publicly and C30 is unmet; publication of a stale offer misleads | **Yes** — public `car.html`/`main.js` + one payload field (W1/W2) | ✅ **Decided: 1A** — derived caution, additive only |
| **OD-2** ✅ **RESOLVED — Option A (blocking on publication only)** | Is the duplicate queue blocking or advisory? | **Blocking only for publication**; advisory everywhere else | Never holds up admin work, but prevents a flagged duplicate reaching the public site | Fully blocking stalls the admin; fully advisory risks a duplicate going public | §6.6, §7.4, publication guard | ✅ **Decided (owner, 2026-10-21): Option A** — records managed normally; publication blocked while review is unresolved |
| **OD-3** | Reuse `dedupe.ts` by adaptation, or a small parallel scorer? | **Small parallel scorer** | `dedupe.ts` inputs are discovery-shaped (`DiscoveredCandidate`/`DedupeExisting`); coupling CRM code to them is unnecessary | Reusing it wholesale couples two subsystems and risks breaking discovery | New `src/services/duplicate-review.ts` | ☐ Approve ☐ Share one implementation |
| **OD-4** ⏸ **OWNER DECISION (P1); app side already P1** | Where do offer photos live, given that **both existing buckets are public**? | **CORRECTED — Design P1**: a new **private** `offers` bucket + short-lived signed URLs for admin viewing, with a deliberate **copy** into the public `cars` bucket at publish time (§S1-4b). The earlier "reuse the `cars` bucket" recommendation **is withdrawn**. **Already built:** the photo repository stores an opaque private reference and never builds a URL, uploads, signs or copies (`src/db/offer-photos.ts:9-30`), so nothing can disclose a photo today | The old recommendation was verified to breach C4: `README.md:203-207` and `src/lib/storage.ts:34, 58` show the bucket serves `/object/public/` URLs to anyone; hiding a photo in the UI is not privacy | Reusing the public bucket discloses confidential dealer photos with no revocation path short of deletion | **Owner:** create the private `offers` bucket (console). **Code (unlocked by it):** `UploadPurpose` gains `'offer'`; one signed-URL function in `src/lib/storage.ts`; publish-time copy in the gate | ☐ Approve P1 ☐ P2 (external URLs only) ☐ P3 (accept public, amend C4) |
| **OD-5** ✅ **RESOLVED** | Are representative photos chosen explicitly by the admin? | **Yes — explicit choice per published listing. Implemented:** `add()` never sets the flag, `setRepresentative()` is the only promotion path, `representativeFor()` reads only promoted photos. No inheritance path exists | Satisfies C6: no automatic photo inheritance can silently represent other offers | Auto-inheritance would publish a photo the admin never vetted | `offer_photos.is_representative`, admin UI (**done**) | ✅ **Decided: explicit choice** |
| **OD-6** ✅ **RESOLVED** | Staleness window in days | **30 days, as the named constant `DEFAULT_STALE_AFTER_DAYS`. Implemented:** declared once, used by `isFresh`/`stale` and by `availabilityNoteFor` | Long enough for real dealer contact cycles; short enough that "confirmed" means something | Too long = stale shown as live (violates C30); too short = constant false alarms | `src/db/dealer-offers.ts:110` + the derived caution (**done**) | ✅ **Decided: 30 days** |
| **OD-7** | Money representation | **Whole RWF integers; reject non-integers in new routes (recommendation strengthened by evidence — see §S1-2)** | `cars.price` is already a whole-RWF number divided nowhere, and three existing formatters assume it | Minor units would need a divisor in three formatters and in financing maths | Every price column + validation | ☐ Approve ☐ Minor units |
| **OD-8** | Is "one active offer per (dealer, vehicle)" the right grain? | **Yes** — the partial unique index enforces it | It is a real rule: a dealer cannot have two live offers on one car | Too narrow if a dealer runs two simultaneous campaigns; too wide permits ambiguous duplicate live offers | The index predicate (§5.4) | ☐ Approve ☐ Widen (e.g. per campaign) |
| **OD-9** | Discovery + model may both publish a `cars` row for the same real car | **Accept as a stated limitation**; no automatic reconciliation | The two subsystems record different things by design | Two public rows for one car is confusing but not dangerous | Nothing structural; an admin note/marker at most | ☐ Accept ☐ Want reconciliation (larger) |
| **OD-10** | Add RLS / a reduced-privilege DB role? | **Not in this phase.** If wanted, scope as "RLS **plus** a non-`service_role` app role", separately approved | The app connects with `service_role`, which **bypasses RLS** — RLS alone would be a false sense of protection | Without it, a direct DB connection bypasses every rule (§9.1) — a real, pre-existing exposure | A production credential + DB change, outside 1A+1B | ☐ Defer ☐ Schedule separately |
| **OD-11** | Git/artifact hygiene — regenerate `supabase-seed.sql`, untrack `data/db.sqlite`, commit the outstanding batch? | **Do all three, as separate housekeeping** — not in this task (C35) | The seed is stale and misleading; the tracked DB file is committed noise; uncommitted work has already been lost twice | Losing uncommitted work again; a misleading schema artifact | Not application code | ☐ Approve housekeeping ☐ Defer |
| **OD-12** 🆕 | Accept that **withdrawal is not fully expressible in `cars` alone** — the authoritative state lives on `vehicle_models.publication_status` and the row is de-listed? | **Yes** — accept the split, keeping C31 intact | C31 forbids a status change, so a public "withdrawn" status is unreachable | If not accepted, the only alternatives are a `cars.status` change or leaving withdrawn listings live | `vehicle_models.publication_status` + de-listing in the read path | ☐ Accept ☐ Change `cars.status` (separate decision) |
| **OD-13** 🆕 | Must a withdrawn listing's **photos** be purgeable (dealer withdraws consent)? | **Not in 1A+1B**; note that feed removal does not revoke a direct photo URL | §7.6 archives rather than deletes | A third party could still fetch a photo whose use was withdrawn | A deliberate `removeStoredImages()` step; **under OD-4 P1 only the public publish-time copy is exposed** | ☐ Defer ☐ Add a purge action |
| **OD-14** ✅ **RESOLVED (W-A)** | How is a withdrawal expressed publicly, given C31 forbids a status change and C18 forbids a schema change? | **W-A** — exclude the row from the **catalog feed** while `/car/:id` still resolves and shows a "no longer offered" state (**decided — §S1-11**) | It is the only shape that satisfies C7, OD-12 and C30/C32 together | W-B breaks the URL promise; W-C states something false; W-D drops a confirmed requirement | The feed filter + a `car.js` withdrawn state — **W2** | ✅ **Decided: W-A** |

**Tally:** **OD-1 ✅ 1A, OD-2 ✅ Option A (blocking on publication only), OD-5 ✅ explicit choice, OD-6 ✅ 30 days, OD-14 ✅ W-A are resolved and implemented** (**OD-3 ✅** parallel scorer, owner-approved). **OD-4 is the only remaining owner decision** — and only for the private bucket (a console action), since the application side is already built to P1's privacy shape. The **PostgreSQL release gate** remains the only technical blocker (Phase 2). **OD-7, OD-8** are confirm-only and affect S3–S8. OD-9 through OD-13 are explicitly out of scope for 1A+1B.

**⚠ Two recommendations in earlier revisions of this document were wrong and are withdrawn here.** OD-4 recommended reusing the public `cars` bucket — verified to breach the privacy requirement (§S1-4a). The withdrawal mechanism was described as "status/visibility" — but C31 rules out status and C18 rules out a visibility column, so no data lever exists (§S1-1a). Both are recorded in **§S1-10** rather than quietly edited.

---

## S1-7. Scope confirmation

**Confirmed. Phase 1A+1B implements none of the following.** Each is verified as absent from this phase's schema, routes, UI and tests:

| Excluded | Status in this phase | Where its absence is enforced |
|---|---|---|
| **Customer CRM** (`customers`, `customer_lead_links`) | **Not built** | §4.2, §4.3; no table in §5.2 |
| **Customer requirements** (`customer_requirements`) | **Not built** | §4.2; §5.2 deliberately omits it |
| **Matching** (`matches`, candidate suggestion, state machine) | **Not built** | §4.2; §4.3 records the admin-controlled rule for the later phase |
| **Follow-up tasks** (`follow_up_tasks`) | **Not built** | §4.2; in-app-only reminders recorded as a later dependency (§4.3) |
| **Dealer login / self-service** | **Not built** | C1; every route is `requireAdmin` (§8.1) — there is no dealer identity at all |
| **WhatsApp automation / outbound reminders** | **Not built** | C33; no `WA_*` usage, no notification code (§13) |
| **`cars` schema change** | **None** | C18; `src/db/schema.ts` untouched; §13 "never touched" list |
| **`leads` schema change** | **None** | C21; `leads` definition untouched |
| **`cars` data migration** | **None** | §10.2; additive tables only |
| **`leads` data migration / merge / delete** | **None** | C21; `data/db.sqlite` untouched (§13 note) |
| **`cars.status` change** | **None** | C31; the three existing values stand (§S1-1) |

**Neither `cars` nor `leads` is modified by this phase in any way** — not schema, not data, not status values. `cars` is written only as a **publication output** by the new gate (§6.2), exactly as the existing discovery path does, and `leads` is not touched at all.

---

## S1-8. Corrections to the earlier revision, and remaining unknowns

**Corrections made by this step (both were UNVERIFIED before and are now VERIFIED):**

| Item | Before | Now | Evidence |
|---|---|---|---|
| Transaction support | UNVERIFIED — mitigation was "transaction *if* supported, else event-first" | **VERIFIED supported** — mitigation is a single `sql.tx()` per mutation | `src/db/base.ts:31-32`, `src/db/sqlite-driver.ts:92-116` |
| `PRAGMA foreign_keys` | UNVERIFIED — FK enforcement uncertain | **VERIFIED ON** for SQLite; PostgreSQL always enforces | `src/db/sqlite-driver.ts:50` |
| Money representation (OD-7) | ASSUMPTION | **Recommendation strengthened by evidence**: whole RWF integers, matching existing formatters and financing maths | `public/js/site.js:56-58`, `public/js/main.js:147-149`, `public/js/site.js:117` |
| RLS | "no RLS found" | **VERIFIED zero matches** for any RLS statement; **and** the app uses `service_role`, which bypasses RLS by design | repo-wide search; `src/lib/storage.ts:46-50` |

**Unknowns still open after S1:**

| Unknown | Evidence needed | Blocks S2? |
|---|---|---|
| Partial unique index on the production PostgreSQL engine | A round trip against a disposable PostgreSQL instance | **No** — release gate (§12, test 15) |
| Supabase backup policy | Owner checks the Supabase console (§10.3) | No |
| Live production behaviour | `derickmotors.rw` does not resolve from this environment | No |
| Whether a third bucket/purpose is wanted (OD-4) | Owner decision — and **now consequential**: the existing buckets are verified public, so this is a privacy decision, not a convenience one | No |

**Corrections added by the reconciliation pass (§S1-1a, §S1-4a–S1-4c):**

| Item | Before | Now | Evidence |
|---|---|---|---|
| Offer-photo storage (OD-4) | "Reuse the existing `cars` bucket" | **Withdrawn — the bucket is public.** Three options in §S1-4b, **P1 recommended** | `README.md:203-207`; `src/lib/storage.ts:34, 53, 58`; `supabase-seed.sql:190`; zero matches for `createSignedUrl`/`getPublicUrl` |
| Withdrawal mechanism | "de-list via status/visibility" — **but C31 forbids status and C18 forbids a visibility column** | **Mechanism named concretely**: exclusion from the catalog feed, with `/car/:id` kept resolving (**W-A**), recorded as **OD-14** | `src/routes/cars.ts:63-66`; `src/services/inventory.ts:6-9`; `public/js/main.js:68-69`; `public/js/car.js:134-139` |
| "No public change is needed" | Stated without qualification in §6.2 and §6.8 | **Qualified** — the API *shape* is unchanged; the *contents* must change for a withdrawal, which is W2 | §S1-1a reconciliation table |

**Nothing further can be resolved by reading the repository.** The remaining open items are owner decisions, not unknowns.

---

## S1-9. What S1 has produced, and the approval requested

**Produced:** answers to the seven questions, grounded in verified code; the OD-1…**OD-14** decision table; the closure of two previously UNVERIFIED technical items; the strengthening of the OD-7 recommendation from assumption to evidence; **the withdrawal reconciliation of §S1-1a and the offer-photo privacy correction of §S1-4a–S1-4c**; the reconciliation index of §S1-10; and the scope confirmation of §S1-7.

**Not produced, deliberately:** no code, no DDL, no table, no route, no test, no UI, no config, no package change, no seed regeneration, no database operation, no Git operation, no deployment.

**Approval requested — S2 only.**

Authorising S2 would permit **one new file**, `src/db/crm-ddl.ts`, containing the DDL of §5.2 in the SQLite flavour, plus the minimal registration change needed for it to run — **no table would be created in any persistent database by that authorisation**, because S2's deliverable is the DDL module and its isolated tests, not a migration against `data/db.sqlite`.

**Before S2 begins, one decision is required:**

- [ ] **OD-1** — approve Option 1A (or choose 1B/1C, or relax C30).

**Recommended to answer alongside S2, but not blocking it:** OD-4, OD-7, OD-8 (these shape S3–S8). **OD-4 is now a privacy decision** since both existing storage buckets are verified public (§S1-4a), and **OD-14 should be answered with OD-1** because both determine the same public work (W1/W2). *(OD-2 ✅ decided 2026-10-21 — Option A; OD-3 ✅ parallel scorer; OD-5, OD-6 ✅ resolved.)*

**Explicitly deferred, no action:** OD-9, OD-10, OD-11, OD-12, OD-13.

**Standing instruction honoured:** no Git cleanup, no seed regeneration, no database migration, no production access, no deployment. This step stopped at the end of S1 and awaits written approval.

---

## S1-10. RECONCILIATION — every place the two corrections reach, and what changed

**Why this section exists.** The two findings in §S1-1a and §S1-4a contradict statements made elsewhere in the document. Rather than edit them quietly, every affected location is listed here so the owner can check the reconciliation is complete.

### Correction A — offer photos: the `cars` bucket is public, so the old OD-4 recommendation is withdrawn

| Location | What it said | Now |
|---|---|---|
| §5.5, "Photos (OD-4)" bullet | Offer photos go to the existing `cars` bucket | **Withdrawn**; points to §S1-4b, where P1 (private bucket + signed URLs) is recommended |
| §2.10 table row OD-4 (line ~179) | "Reuse the existing Supabase Storage path … or accept that internal offer photos are admin-session-only?" | **Both are wrong**: reuse is public, and admin-session-only *display* does not make a URL private. Rewritten |
| §S1-4 | The whole section proposed the `cars` bucket | Replaced by **§S1-4a** (the verified finding) and **§S1-4b** (three designs, P1 recommended); the Vercel-consequence table and its photo-URL risk row kept below |
| §S1-6, OD-4 row | "Existing abstraction, existing `cars` bucket, `offer-*` prefix" | **P1**, with the old recommendation explicitly marked withdrawn |
| §S1-8, unknowns | "Whether a third bucket/purpose is wanted (OD-4) — owner decision — No" | Same, but flagged as **consequential and privacy-bearing** |
| §16.1, OD-4 entry | Recommendation: reuse the bucket | Rewritten with the four bullets, the corrected trade-offs and the verified evidence |
| §16.2, checklist | "OD-4 — approve the `cars`-bucket approach" | Rewritten to the three corrected options |

**Unchanged by this correction, deliberately:** `storeUpload()`'s refusal to fall back to ephemeral `/tmp` (`src/lib/storage.ts:89-95`), `isOwnedImage()`'s role as the public-use gate (`:71-75`), and the "only a copy we hold may be shown publicly" rule copied from the publish path (`src/services/discovery/sync.ts:892-894`). All three remain correct and are reused by whichever design is chosen.

### Correction B — withdrawal: "status/visibility" was impossible, and the public read path must change

| Location | What it said | Now |
|---|---|---|
| §6.2 | "`GET /api/cars`, `main.js` and `car.html` keep their existing contract, so there is no response-shape change" | Kept for **shape**, with the **contents** qualification added and a pointer to §S1-1a |
| §6.3, lifecycle step 5 | "removes or de-lists the public row" | "**removes the row from the catalog feed**; the row is kept and its `status` is not changed", pointing to §S1-1a |
| §6.7, bill of work | W2 = "a rendering hook so the card and detail page show that caution" | W2 extended to include **the feed filter and the withdrawn state**, with a paragraph on why |
| §6.8, rollout table | "**nothing existing changes**" | Now **seven preserved rows plus one flagged row** for a withdrawal's public effect, and a new risk 6 |
| §6.8, risk 5 | "de-list via status/visibility" | Rewritten — **"status/visibility" was wrong**; the lever is code |
| §5.6, ER diagram | "public catalog (unchanged reader)" | "same shape; feed filters a withdrawn listing — §S1-1a / W2" |
| §S1-1, withdraw row | "removed from public *listing surfaces*" | Kept, with the mechanism named and cross-referenced |
| §S1-6 | Header "OD-1 through OD-11 (+ OD-12, OD-13)" | "OD-1 through **OD-14**"; tally updated |
| §S1-8 | Unknowns table | New correction rows for both findings |
| §16.1 | OD-1…OD-13 | **OD-14 added** |
| §16.2 | Checklist | **OD-14 added** |
| §16.4 | Correction record | New rows 3 and 4 |
| §S1-9 | Approval request | OD-14 added to the "answer alongside S2" note |

### Honest summary of what this pass changed

**No decision was taken, and no application, schema, config, seed, test or database file was touched.** What changed is that two statements the document could not have held simultaneously are now coherent, two wrong recommendations are withdrawn and recorded as withdrawn, and two new owner decisions (**OD-4's storage design as a privacy question; OD-14**) are stated. **A plan that named a mechanism it had simultaneously ruled out was worse than one that is merely incomplete.**

**Still open, and now correctly attributed:** OD-4 (blocks S3), OD-7, OD-8 (shape S3–S8), OD-9–OD-13 (deferred). **Resolved since:** OD-1 ✅ 1A, OD-2 ✅ Option A (blocking on publication only, 2026-10-21), OD-3 ✅ parallel scorer, OD-5 ✅, OD-6 ✅, OD-14 ✅ W-A.

---

## S1-11. RESOLVED — OD-1 and OD-14 (owner delegated the decision; resolved to the safest compliant architecture)

**Authority.** The owner delegated OD-1 and OD-14 ("resolve OD-1 and OD-14 using the safest architecture consistent with the existing application and the agreed business requirements"). This section records the decisions, the reasoning, and — critically — the **exact, bounded public-code cost** each one carries. Nothing here changes the schema, and nothing here is implemented yet: this is the design decision that unblocks **S8 / Step B**.

### Decision OD-1 — **Option 1A**, with the caution derived and additive

**Chosen:** **Option 1A** (§6.5). `cars.status` keeps its existing three values and is never repurposed. A published listing carries an **availability caution** as an *added* payload field, and the card / detail page render the mandatory sentence *"Contact Derrick Motors to confirm availability."*

**Why 1A and not 1B or 1C.**

- **Not 1B** (map stale → existing `reserved`). `reserved` is a *real* public state meaning a customer has a hold on that car. Using it to mean "we have not re-confirmed this offer recently" is **false in a different way** than doing nothing, and it collides with the genuine reserved state already used by the catalog. Repurposing a live enum value is the kind of change C31 exists to prevent.
- **Not 1C** (a free-text note stored on the `cars` row). 1C was proposed as the "cleanest separation", but it is neither necessary nor safe here: it demands a **new `cars` column**, which C18 forbids, and a stored note can drift out of sync with the actual verification state. The caution must be **derived at read time from `vehicle_models` / `dealer_offers`**, not stored on `cars`.
- **1A is the minimum that satisfies C30** and touches the smallest possible surface. Because the caution is **derived**, it can never go stale in the database; it is correct the moment an offer's `verified_at` ages past the window (OD-6).

**The exact mechanism (bounded, so it can be reviewed).**

1. **What is added to the payload.** Exactly one optional field on a car that has a publication record, e.g. `availabilityNote` — a short string, present only when the listing is stale or unconfirmed. A car with **no publication record** (every car that exists today) simply **omits the field**, so its JSON is unchanged.
2. **Where it is added.** A single **server-side enrichment** step on the read path, alongside the existing `withFinancingSummary` mapping in `src/routes/cars.ts:65` — or in `cachedCars()` (`src/services/inventory.ts:6-9`) so the memo and the payload cannot disagree. This is **additive**: it never removes a field, never reorders, never changes an existing value.
3. **Where it is rendered.** One conditional block in `public/js/main.js` (card) and `public/js/car.js` (detail page), both guarded on the field being present. `status` rendering is untouched.
4. **What is NOT done.** No new `cars.status` value (C31). No `cars` schema change (C18). `GET /api/cars` **field set for existing cars is unchanged**.

**Honest cost.** This *is* a public-code change (W1/W2). It is stated as such in §6.7 and §6.8 rather than denied. The mitigation is that it is strictly additive and conditional, so every existing car renders byte-for-byte as before.

### Decision OD-14 — **W-A**: exclude from the catalog feed, keep `/car/:id` resolving

**Chosen:** **W-A** (§S1-1a). On withdrawal, the listing's authoritative state is `vehicle_models.publication_status = 'WITHDRAWN'`. The `cars` row is **kept and its `status` is never written**. The row is **excluded from the catalog feed**, while `/car/:id` **still resolves** and renders an explicit **"no longer offered"** state.

**Why W-A and not W-B, W-C or W-D.**

- **Not W-B** (remove everywhere, `/car/:id` 404s). It breaks a promise the plan makes twice (§6.8 risk 5, OD-12): a published URL must keep resolving, and the record must never be lost (C7). A 404 on a previously-public listing is a silent data loss from the visitor's point of view.
- **Not W-C** (write `cars.status='sold'`). It would state something **false** — the vehicle is not sold, it is simply no longer offered by Derrick Motors — and it requires lifting C31, a constraint the owner reaffirmed.
- **Not W-D** (ship publication with no withdrawal). It drops a confirmed requirement (C7) and would leave a withdrawn listing publicly live, which is precisely what C30/C32 forbid.

**The exact mechanism (bounded).**

1. **Server-side exclusion, one place.** When building the feed, a `cars` row whose publication record is `WITHDRAWN` is **omitted from the catalog-feed payload**. A row with **no publication record** — every car that exists today — is **always included, unconditionally**. This is where the "existing behaviour preserved" test (§12 test 13) is anchored.
2. **Detail page keeps its lookup.** `/car/:id` uses a **separate path** so the row still resolves; when the publication record is `WITHDRAWN`, `public/js/car.js` renders the "no longer offered" state instead of the normal listing. This is the one `car.js` change W-A requires.
3. **No data lever is used.** No `cars.status` write (C31). No `cars` schema change (C18). No row deletion (§7.6).
4. **What is NOT done.** The row is never deleted; its `status` is never touched; the model, offer and photo records are untouched and remain readable in admin.

**Honest cost.** Like OD-1, this is a genuine public-code change (W2) — a feed filter plus a `car.js` withdrawn state. It is the **only** shape that satisfies C7, OD-12 and C30/C32 simultaneously, and §S1-1a already states that no data-only lever exists.

### Consequence for Step B / S8, and what this unblocks

Both decisions land in the **same** W1/W2 unit of work, so Step B (the publish gate) is now fully specified:

- **Publish gate (W3):** the CRM creates **at most one** `cars` row per `vehicle_models` row, recording `published_car_id` on the model. It writes through the `cars` **repository** directly, never through `POST /api/cars` — because that HTTP route silently drops unknown fields (§6.8 risk 3) and would lose the caution and linkage.
- **Duplicate-listing prevention:** the gate refuses to publish if the model already has a `published_car_id` (one public listing per canonical model — C2), and the existing `POST`/`PUT /api/cars` routes are left untouched so manual inventory editing keeps working exactly as today.
- **Price:** `cars.price` is copied from `vehicle_models.retail_price_rwf`, **never** from `dealer_offers.asking_price` (C4, §S1-2), and the gate refuses unless `> 0`.
- **Caution (W1):** derived at read time as above; the gate itself stores **no** caution on `cars`.
- **Withdrawal:** flips `publication_status` to `WITHDRAWN`; the feed filter and the detail state handle the public consequence per W-A.

**Still open and shaping S8, but not blocking the decision made here:** OD-5 (explicit representative photo) and OD-6 (staleness window). Both are recorded as assumptions in §16.3 and can be answered as S8 is built. **OD-4 (P1)** remains the outstanding S3 blocker and is a privacy decision for the owner.

**No code was written for OD-1 or OD-14 in this pass.** This section is the decision of record; the implementation is S8 / Step B and is gated by the review sequence in §11.

---

## S1-12. Step B is implemented, and the exact production-activation steps

**Status.** Step B (the S8 publish gate) is **implemented and tested on SQLite**, in this working tree, not committed. It is the last functional piece of Phase 1A+1B. The activation steps below are what separates "works locally" from "safe to turn on in production", and they are deliberately **not executed**.

### S1-12a. What was added (files, in one place)

| File | Change | Public-facing? |
|---|---|---|
| `src/services/crm-publish.ts` | **New.** The publish gate, withdrawal, and the two read-path helpers (`withdrawnCarIds`, `availabilityNoteFor`) | Indirectly (see below) |
| `src/db/vehicle-models.ts` | `setListingPrice`, `markPublished`, `setPublicationStatus` — the only writers of `listing_price_rwf`, `published_car_id` and withdrawal | No |
| `src/routes/crm.ts` | Three admin routes: `POST /vehicle-models/:id/listing-price`, `/publish`, `/withdraw`, all behind `requireAdmin` | No |
| `src/routes/cars.ts` | `GET /api/cars` gains a **withdrawn-row filter** and an **additive caution field**; a new `GET /api/cars/:id` detail route | **Yes — additive, conditional** |
| `src/types.ts` | `Car.availabilityNote?` and `Car.withdrawn?` (both derived, never stored) | No |
| `public/js/main.js`, `public/js/car.js`, `public/car.html`, `public/css/style.css` | The caution line on the card and detail page, and the "no longer offered" withdrawn state | **Yes** |
| `public/admin/admin.js` | Price / Publish / Withdraw actions on the model screen, with a confirmation on both public-affecting actions | No (admin only) |
| `src/tests/crm-api.test.ts`, `crm-ui.test.ts`, `crm-schema.test.ts` | 26 new tests covering every property below | — |
| `tools/probe-step-b.mjs`, `tools/crm-postgres-gate.mjs` | **New.** The end-to-end probe and the PostgreSQL gate script (allowlist-hardened) | — |
| `src/db/target.ts`, `tools/probe-db-guard.mjs`, `tools/probe-boot-guard.mjs`, `src/tests/db-target.test.ts` | **New.** The database-target policy, its two probes and its unit tests (the incident fix) | No |
| `tools/probe-gate-guard.mjs`, `tools/probe-gate-env-leak.mjs` | **New.** Offline proofs that the gate refuses non-disposable targets and cannot select the `.env` URL | — |
| `docs/INCIDENT-PRODUCTION-CONTACT.md`, `docs/POSTGRES-GATE-SETUP.md`, `docs/POSTGRES-GATE-RESULT.md`, `docs/STORAGE-OFFERS-BUCKET.md` | **New.** The incident record, the disposable-Postgres setup, the **executed gate result (PASS)**, and the private-bucket console procedure | — |

### S1-12b. The properties proven, and how

Verified by the full suite (**512 tests, 28 files, green**) and by the end-to-end probe (`tools/probe-step-b.mjs`, 23 assertions) against a guarded isolated server:

1. Publishing creates **exactly one** `cars` row, linked back through `published_car_id`.
2. Publishing **again is idempotent** — it returns the same listing, never a second one (duplicate-listing prevention).
3. `cars.price` equals `vehicle_models.listing_price_rwf` and a dealer's `asking_price` **never** reaches it.
4. Publishing **refuses** without a price, while a duplicate review is unresolved, and for an archived model — each with a readable reason.
5. Withdrawal removes the row from the catalog feed, **keeps** the row, and **never writes `cars.status`**.
6. `/car/:id` still resolves after withdrawal and renders the explicit "no longer offered" state.
7. A car with **no publication record** is returned by `GET /api/cars` **unchanged**, with no `availabilityNote` and no `withdrawn` field.
8. The public catalog read path is **fail-safe when the CRM tables do not exist** (which is the current production state): `withdrawnCarIds()` returns an empty set and `availabilityNoteFor()` returns `null`, so the feed is byte-for-byte what it is today.

Property 8 is the critical safety property: it means shipping this code **before** the CRM tables exist in production changes nothing on the public site.

### S1-12c. The production-activation sequence (NOT executed — owner-gated)

**Status of prerequisites (updated):** the **PostgreSQL gate is CLEARED**. It was run against a disposable local PostgreSQL **16.15** (official EDB no-installer binaries, loopback-only on port 55432, `scram-sha-256` password auth, the disposable `crm_gate` database only) and **passed with exit code 0, every assertion PASS**; the full output is preserved in `docs/POSTGRES-GATE-RESULT.md`. Two defects were found and fixed **in the gate script itself** (a missing `internal_ref` in a seed insert, and a poisoned transaction after an expected failure) — neither was a CRM schema defect. Post-run verification confirmed the `ROLLBACK` persisted nothing (0 tables). **OD-5 ✅ and OD-6 ✅ are resolved and implemented**; **OD-4 is narrowed to one owner console action** (create the private `offers` bucket — procedure in `docs/STORAGE-OFFERS-BUCKET.md`) — the application side is already P1-shaped, and publication does not depend on photos. **Registering `ensureCrmSchema()` is now technically unblocked, but still requires the owner's explicit instruction** and the decisions below.

Ordered so each step is independently reversible and nothing touches production data until the schema is proven.

**Step 0 — Prerequisites (owner, before anything else).**
- **0a. Record a backup / recovery point.** Confirm the Supabase project's backup/PITR setting in the console and note the timestamp. *Unverified here:* the project's backup policy cannot be read from this checkout, so this remains an owner check (RISK §14).
- **0b. Decide OD-4 and, if P1, create the private `offers` bucket.** Until this exists, offer photos cannot be stored — but **publication is unaffected**, so it does **not** block steps 1–5.
- **0c. Choose the PostgreSQL gate host** — a disposable Postgres 15/16 (local install, container, or a throwaway managed instance). Never Supabase, never production. The gate uses an **allowlist**: it accepts a target only when the host is **loopback** (`127.0.0.1`/`localhost`/`::1`) or is **explicitly named** in `CRM_GATE_ALLOW_HOST`, and it **refuses Supabase unconditionally** — even if that host were placed in `CRM_GATE_ALLOW_HOST`. Setup instructions, including a no-admin no-service option, are in `docs/POSTGRES-GATE-SETUP.md`.

**Step 1 — Clear the PostgreSQL gate (the release gate for step 3).**
```
$env:DATABASE_URL='postgres://postgres:<throwaway-disposable-only>@127.0.0.1:55432/crm_gate'   # DISPOSABLE only
node tools/crm-postgres-gate.mjs
Remove-Item Env:DATABASE_URL
```
The gate **never reads `.env`** and reads only `DATABASE_URL`, so a checkout whose `.env` sets `SUPABASE_DB_URL` cannot leak into it; `tools/probe-gate-env-leak.mjs` proves that even if that value *did* reach `DATABASE_URL`, the allowlist refuses it (6/6). The gate re-reads `src/db/driver.ts` first and fails if its rewrites drifted, then translates the real CRM DDL, runs it inside one transaction, and checks: DDL execution and idempotency, all six tables, the additive-migration path, the partial unique index predicate, CRUD and the derived timestamp default, `UNIQUE`/`NOT NULL`/foreign-key enforcement (23505/23502/23503), the one-active-offer rule with history accumulating and slot reuse after withdrawal, representative-photo promotion and clearing on archive, the activity log, the `?`→`$n` placeholder rewrite, savepoint rollback, and that its own tables are gone afterwards — then **`ROLLBACK`s**, so nothing persists. Exit code 0 with every line `PASS` is the gate. **The gate has been cleared** (see `docs/POSTGRES-GATE-RESULT.md`) — re-run it whenever the schema or the translation changes, and **do not proceed with step 3 if a re-run fails.**

**Step 2 — Register the schema (additive, in code, deployable).**
Today `src/db/crm-schema.ts` is imported **only by test files** — never by the application boot path (verified: `grep` for `crm-schema'` matches `src/tests/*` and the module itself, and no `src/index.ts`/`src/app.ts` import). **That absence is the gate**: registering means adding one import to the boot path.
- On registration, `ensureCrmSchema()` queues an init task that runs `engineSql(sql.engine, CRM_DDL)` plus the additive `CRM_ADDITIONS` loop. `CREATE TABLE IF NOT EXISTS` makes re-running a no-op (`crm-schema.test.ts` pins initialisation-twice).
- **⚠ It performs no engine check.** It is *not* true that the function returns early on PostgreSQL — it runs the DDL on whatever engine is active. The gate is therefore **the missing import, not a runtime guard**, and nothing must import it until step 1 has passed.
- **Reversibility:** the tables are additive and unused by any public path until a model is published, so leaving them in place is inert; `withdrawnCarIds()`/`availabilityNoteFor()` remain fail-safe.

**Step 3 — Verify against production, read-only first.**
With tables present: confirm `/api/cars` returns the **same rows and field set** as before (no `availabilityNote`, no `withdrawn`), and the admin CRM screens load. **No model is published yet**, so the public site is byte-for-byte unchanged. This is the single most important check: it proves the fail-safe read path holds in production.

**Step 4 — First real publication, deliberately, one listing.**
Create one real model → set its listing price (whole RWF) → publish. Confirm: exactly **one** `cars` row added; the price equals `listing_price_rwf`; the caution appears only if its representative offer is stale. Then **withdraw** it and confirm it leaves the feed while `/car/:id` still resolves with the "no longer offered" state.

**Step 5 — Rollback.**
- **Step 4 rollback:** withdraw (removes the listing, keeps the record). The published `cars` row can also be left `status='available'` and withdrawn — never deleted (§7.6).
- **Step 3 rollback:** no action; nothing was changed.
- **Step 2 rollback:** stop registering the schema; the additive tables stay unused. **No down-migration is declared** (C35) — the tables are additive-only, so there is nothing destructive to undo.
- **Emergency:** revert the deployment to the previous build. Because the read path is fail-safe when CRM tables are absent **or** present-but-empty, a revert to the prior build is safe with the tables in place.

**What still needs approval before any of this runs:** the owner's go-ahead for step 0, a disposable Postgres for step 1, and an explicit instruction to register the schema (step 2) and deploy. **None of it has been executed.**

### S1-12d. What was deliberately **not** done

- **No commit, push or deploy.**
- **No schema registration**, so production has no CRM tables and the public site is unaffected by this working tree. `ensureCrmSchema()` remains unregistered **because the PostgreSQL gate is unpassed**, not by oversight.
- **No `data/db.sqlite` write** — the real database still has zero CRM tables and 10 cars.
- **No production access** of any kind; the PostgreSQL gate was not run (no instance exists) and is **not** claimed to have passed.
- **No `.env` file changed on disk.** The incident's residual risk was closed **in application code** instead (`src/db/target.ts`), which needs no production-configuration edit: `.env.example` documents `DB_ENGINE`, and a Vercel deploy is unaffected.
- **No private bucket created** and no signed-URL/copy code written — both wait on OD-4 (owner console action).

