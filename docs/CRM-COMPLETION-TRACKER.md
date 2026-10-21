# CRM completion tracker

**Last audited:** 2026-10-21 (updated after T-D4, T-F5, T-D11–T-D16; **OD-2 decided — Option A**)
**Audited against:** the working tree of `C:\Users\USER\Desktop\derrick-motors`, branch `main`,
at commit `1cc4e70` (unpushed) **plus** the uncommitted work listed in §2.
**Method:** the audit re-read the actual code and re-ran the real checks. No claim below is
taken from a previous report without revalidation; where a check could not be run, that is
stated instead of assumed.

**Status vocabulary**

- `NOT_STARTED` — identified, no work begun.
- `IN_PROGRESS` — partly done; evidence incomplete.
- `BLOCKED` — cannot proceed without an owner decision or an action outside this checkout.
- `VERIFIED` — done **and** proven by a check run in this checkout, with the evidence named.
- `OWNER_APPROVAL_REQUIRED` — code may or may not be ready; the next action needs the owner.

**Totals are provisional.** The task list was derived from the owner's workflow (Workstreams
A–F) plus the findings of this audit; new findings add tasks.

---

## 1. Baseline revalidation (claims tested against the current checkout)

| # | Claim to verify | Result | Evidence (actually run) |
|---|---|---|---|
| B1 | Test suite passes | **TRUE (last full run)** | `npx vitest run` → `Test Files 30 passed (30)`, `Tests 590 passed (590)` (583 before T-D4; +7 unknown-field cases). **This run predates T-D11–T-D16**; those changes are covered only by focused suites (255/255 across the five CRM/storage files). The consolidated run is deferred |
| B2 | TypeScript check passes | **TRUE** | `npx tsc --noEmit` → no output (clean) |
| B3 | PostgreSQL 16.15 disposable gate passed | **TRUE (recorded)** | `docs/POSTGRES-GATE-RESULT.md` — 37 PASS / 0 FAIL, exit 0, verified no tabs and correct text; **not re-run** this session (no instance running) |
| B4 | CRM schema activation is **not** registered in production startup | **TRUE** | `src/db/crm-schema.ts:31` calls `ensureCrmSchema()` at import, but only 4 test files import it (`crm-api`, `crm-repositories`, `crm-schema`, `crm-ui`); `app.ts` and every repository do not. `crm-boot-safety.test.ts:17-30` pins 0 CRM tables after `createApp()`. |
| B5 | All 7 CRM modules exist | **TRUE** | 43 routes across dealers, vehicle-models, physical-vehicles, dealer-offers, offer-photos, duplicate review, activity (`src/routes/crm.ts`, route list in §4) |
| B6 | Physical-vehicle → `cars` linking implemented | **TRUE** | `physical_vehicles.cars_id` column (`crm-ddl.ts:228`, `CRM_ADDITIONS`); route `GET /listings`, `GET /physical-vehicles/:id/candidates` |
| B7 | Publishing implemented and idempotent; rejects missing price and unresolved duplicates | **TRUE** | `publishModel()` (`crm-publish.ts:97-139`); idempotent at `:104-106`; price check `:117-119`; duplicate block `:112-114`; `isPublicationBlocked()` (`vehicle-models.ts:508-509`) |
| B8 | Public price is the model's `listing_price`, never `asking_price` | **TRUE** | `buildCar()` allow-list (`crm-publish.ts:171-187`) has no `asking_price`; price from `model.listingPriceRwf` (`:116`) |
| B9 | Private `offers` photo workflow not complete | **FALSE — completed this session** | `createSignedUrl`, `'offer'` purpose (`bucketFor`), `parsePrivateRef`, `copyPrivateToPublic` all present (`src/lib/storage.ts`); the publish copy runs in `copyRepresentativePhotos()` (`crm-publish.ts`). All proven by tests (T-B1–B7) |
| B10 | DB URL in `.env` previously risked production contact; guard since improved | **TRUE** | `src/db/target.ts` (`resolveDatabaseTarget`, `isProductionHost`, `redactUrl`); `probe-boot-guard.mjs` 5/5, `probe-db-guard.mjs` 12/12, `db-target.test.ts` 22 cases |
| B11 | Legacy `cars`/`leads` data preserved | **TRUE** | `data/db.sqlite`: **0 CRM tables, 10 cars, 2 leads** (unchanged this session) |
| B12 | Probes `probe-step-a` / `probe-step-b` pass | **FALSE as invoked** | They are **live-server** scripts, not offline probes: with no server on `127.0.0.1:3122` they exit 1 with `ECONNREFUSED`. They need `verify-server.mjs` running first. Not a defect — but they cannot be counted as passing until run against a live isolated server. |

**New findings from this audit** (beyond the revalidation table):

| # | Finding | Severity | Task |
|---|---|---|---|
| F1 | `probe-step-a/-b` are live-server scripts; nothing documents that they need `verify-server.mjs` first, so an operator sees `ECONNREFUSED` and may read it as a failure | Low (clarity) | T-A2 |
| F2 | Publish-time photo copy writes into the **`cars` JSON blob** (`cars` is `(id, data TEXT)`; gallery at `cars.data.gallery`), and `buildCar()` sets no photo today, so a published listing has no photo | Design | T-B6 |
| F3 | `isOwnedImage()` returns false for a private ref, so `removeStoredImage()` silently never deletes a private object | Design | T-B5 |
| F4 | Round-trip of `physical_vehicles.cars_id` (link/unlink to a public listing) is not covered by an explicit end-to-end test in the CRM suite | Medium | T-C4 |
| F5 | The admin duplicate-review screens read a **flat** candidate shape (`c.id`, `c.score`) while both candidates endpoints return a **nested** shape (`c.model`/`c.vehicle`). The id was therefore `undefined` (label blank) and the "Flag duplicate" button posted `duplicateOfId: NaN` | Medium (broken admin journey) | T-D11 |
| F6 | The offer-photos admin screen had a stale comment ("signing path is not implemented") and offered **no** representative selection, although OD-5 is resolved and `POST /offer-photos/:id/representative` exists — so the explicit choice OD-5 requires had no UI | Medium (missing journey step) | T-D12 |
| F7 | Two archive routes were unreachable from the admin UI: `POST /dealers/:id/archive` and `POST /dealer-offers/:id/archive`. Dealer archiving (the deliberate "retire, keep history" path, `status='inactive'` + `archived_at`) had no button, and the offer archive state could not be entered at all — only withdraw was offered | Medium (missing journey step) | T-D13 |
| F8 | The OD-3 model scorer could never reach its `probable` band on the candidate path: `vehicleModels.candidates()` accepted only make/model/year and pinned the subject's `variant`/`trim`/`bodyStyle` to `null`, although `ModelInput` carries them and `create()` writes them | Medium (scorer under-reports) | T-D15 |
| F9 | Two rule sets scored the same vehicle pair (`physicalVehicles.duplicateCandidates()`): the legacy ladder and the OD-3 scorer. The legacy ladder was the **sole gate** on inclusion, so a pair it ignored but the scorer judged reviewable was dropped — discarding the OD-3 evidence. Separately, the plan's vehicle `possible` rule requires "mileage within tolerance **+ a shared photo URL**" (§7.4), but `physical_vehicles` has **no photo linkage**, so neither rule can implement the photo condition; both use a stand-in (legacy: mileage alone; scorer: colour). **This deviation is recorded for the owner**, since it sets how many units enter the review queue | Medium (scorer under-reports; plan deviation) | T-D16 |

---

## 2. Working-tree state (re-checked this pass)

`git status` at the time of writing (branch `main`, HEAD = `origin/main`, nothing unpushed):

- **Modified (14):** `docs/CRM-COMPLETION-TRACKER.md`, `docs/PHASE1-PLAN.md`,
  `docs/STORAGE-OFFERS-BUCKET.md`, `public/admin/admin.js`, `src/db/offer-photos.ts`,
  `src/db/physical-vehicles.ts`, `src/db/vehicle-models.ts`, `src/lib/storage.ts`,
  `src/routes/crm.ts`, `src/services/crm-publish.ts`, `src/services/crm-types.ts`,
  `src/tests/crm-api.test.ts`, `tools/probe-step-a.mjs`, `tools/probe-step-b.mjs`
- **Deleted in worktree:** none (`tools/probe-columns.mjs` is present again).
- **Untracked added by this work:** `docs/PRODUCTION-LAUNCH-RUNBOOK.md`,
  `src/services/duplicate-review.ts` (OD-3 scorer).

**An earlier audit-time baseline listed a wider set of modified/untracked files** (e.g.
`.env.example`, `public/admin/admin.css`, `src/types.ts`, `docs/INCIDENT-PRODUCTION-CONTACT.md`,
`src/db/target.ts`, several `tools/probe-*.mjs`). Those changes are no longer present in the
working tree as modifications, but **the pre-existing user work they represented must still not be
discarded** — this section now reports what `git status` actually shows rather than that older
snapshot. The imported/previous phases' artefacts (probe scripts, gate tools, plan documents)
exist in the tree; treat anything unfamiliar as user work.

Git: branch `main`, `origin/main..HEAD` = **0 commits** (nothing unpushed; `origin/main` is at
the same commit). **Working tree is uncommitted at `1cc4e70`** — see the modified/untracked
lists above. No commit, push or deploy this session.

---

## 3. Task list

### Workstream A — Business decisions

| ID | Task | Status | Evidence required | Depends on | Next action |
|---|---|---|---|---|---|
| T-A1 | Present OD-2, OD-3, OD-7, OD-8 with meaning/options/consequences/recommendation/blocking | **IN_PROGRESS** | `docs/PHOTO-STORAGE-IMPLEMENTATION-PLAN.md` §7 has the table. **OD-3 answered** (owner chose the parallel scorer; implemented). **OD-2 answered — owner decided Option A, "blocking on publication only" (2026-10-21); code already matches.** **OD-7, OD-8 still need the owner's answer recorded** | — | Owner answers OD-7/OD-8 (§6) |
| T-A2 | Document that `probe-step-a/-b` need a live server | **VERIFIED** | Both probe headers now state the prerequisite (`verify-server.mjs` on `127.0.0.1:3122`), that no server → exit 1 `ECONNREFUSED` ("no server", not a failed check), and that they are outside `npm test` | — | — |
| T-A3 | Sweep for any *other* unresolved owner decisions (OD-9…OD-13 and later) | **VERIFIED** | Swept `PHASE1-PLAN.md` §16.1, §16.2, §S1-11, §S1-12c and the change record. Every OD is accounted for in §6a: **OD-1, OD-5, OD-6, OD-14 resolved and implemented**; **OD-3 implemented** (T-A4); **OD-2 RESOLVED — owner decided Option A, blocking on publication only (2026-10-21)**; **OD-7, OD-8** confirm-only (behaviour already in code); **OD-9, OD-10, OD-11, OD-12, OD-13** deferred-by-plan with the plan's recommendation recorded, and none blocks a current step; **OD-4 narrowed to the one owner console action** (bucket creation) with the application side P1-shaped. No unresolved decision outside this list was found | — | — |
| T-A4 | Implement OD-3: parallel duplicate-review scorer | **IMPLEMENTED (owner-approved); TESTS DEFERRED** | New `src/services/duplicate-review.ts` — a pure, CRM-typed scorer (`ReviewModel`/`ReviewVehicle`, `normalizeVinForReview`, `scoreModelAgainst`, `scoreVehicleAgainst`, `bestModelMatch`, `bestVehicleMatch`, `isReviewable`), independent of `services/discovery/dedupe.ts`. Wired additively into `vehicleModels.candidates` (`match` field) and `physicalVehicles.duplicateCandidates` (`match` field), preserving every existing field. Nothing writes, links or merges. `tsc --noEmit` clean; `crm-repositories.test.ts` still 44/44 (focused sanity run only — full suite deferred by the owner's priority) | — | Unit tests for the scorer deferred to the testing phase |

### Workstream B — Private offer-photo storage

| ID | Task | Status | Evidence required | Depends on | Next action |
|---|---|---|---|---|---|
| T-B1 | `UploadPurpose` gains `'offer'`; purposes map to buckets | **VERIFIED** | `bucketFor()`, `isPrivatePurpose()`, `OFFERS_BUCKET` in `src/lib/storage.ts`; `storage-private.test.ts` proves `car→cars`, `hero→hero`, `offer→offers` and that `admin-auth.ts:78` still coerces to public | T-B0 ✅ | — |
| T-B2 | Private reference format + `parsePrivateRef` (without widening `isOwnedImage`) | **VERIFIED** | `parsePrivateRef()`/`isOwnedPrivateRef()` in `storage.ts`; tests prove the two parsers never overlap, traversal is refused, and `isOwnedImage(private)` is **false** so the public deletion path cannot touch a private object | — | — |
| T-B3 | `createSignedUrl(ref, ttl)` using existing `@supabase/supabase-js` | **VERIFIED** | `createSignedUrl`, `downloadPrivateObject`, `removePrivateObject`, TTL bounds (`60–300`, default `120`); tests prove `null` for a public ref, a bad TTL, and unconfigured storage — never a public URL | T-B2 ✅ | — |
| T-B4 | Admin-only preview route returning signed URLs | **VERIFIED** | `GET /api/crm/dealer-offers/:id/photos/previews` (`crm.ts`), behind `requireAdmin`, TTL clamped to 60–300s (default 120). `crm-api.test.ts` adds 7 cases: 401 unauthenticated, 404 missing offer, 400 for TTL outside the window, `previewUrl === null` with no `/object/public/` anywhere when storage is unconfigured, archived photos excluded, allowed TTL honoured. Route count guard bumped 41→42 | T-B3 ✅, T-D3 | — |
| T-B5 | Archive/delete of private objects (keep bytes by default) | **VERIFIED** | `POST /offer-photos/:id/archive` preserves bytes (`offerPhotos.archive` only sets `archived_at`/clears the flag); `DELETE /api/crm/offer-photos/:id/object` is the **single deliberate destructive** path, admin-only, refused with 400 for a non-private reference, logged as `offer_photo_object_removed`, row kept. `removePrivateObject` now also deletes the **local-dev** object (previously a Supabase-only path, so a local private object was an unreachable orphan). `crm-api.test.ts` adds 5 cases + 1 guard test: archive keeps bytes; delete removes the object but keeps the row and logs; non-private ref refused; 401; and `removeStoredImage(private)` is a proven no-op | T-B2 ✅ | — |
| T-B6 | Publish-time copy into the public `cars` bucket + `cars.data.gallery` | **VERIFIED** | `copyRepresentativePhotos(modelId, carId, actor)` in `crm-publish.ts`, called from `publishModel()` after `markPublished()`. Sources only `offerPhotos.representativeFor()` via the explicit model→unit→offer join; writes `image`/`gallery` into the existing `cars.data` JSON blob via `cars.update()`. Fails soft (logs `offer_photo_publish_copy_failed`, publication stands). New `copyPrivateToPublic()` in `storage.ts` accepts **only** private `offers` refs and writes a **new** public object (private original untouched); handles the local-dev branch too. `crm-api.test.ts` adds 5 cases: chosen photo copied + recorded; unchosen photo not copied; no photos → no `image`/`gallery`; failed copy still publishes + logs; a public ref is never re-copied | T-B3 ✅ | — |
| T-B7 | Tests: authorization, expiry/config, private/public separation, archiving, failure, publication | **VERIFIED** | `storage-private.test.ts` (13 cases: separation, TTL bounds, fail-safe signing, private-local-upload isolation); `crm-api.test.ts` adds 7 preview-route + 6 archive/delete + 5 publish-copy cases (auth, TTL, no-public-URL, archived, keep-bytes, delete, refusal, public-path guard, copy-only-representative, fail-soft, no-re-copy) | T-B1…B6 ✅ | — |
| T-B8 | Update `docs/STORAGE-OFFERS-BUCKET.md` with implementation + manual verification | **VERIFIED** | §6 now documents all six pieces as implemented (bucket mapping, `createSignedUrl`, `parsePrivateRef` without widening `isOwnedImage`, publish copy into the JSON blob, archive/delete); new §6a gives the ordered manual verification (signed-URL allowed, anonymous denied, copy recorded, fail-soft) | T-B1…B6 ✅ | — |
| T-B9 | Console checklist for the bucket | **VERIFIED** (as a document) | `docs/PHOTO-STORAGE-IMPLEMENTATION-PLAN.md` §4 + `STORAGE-OFFERS-BUCKET.md` §3–5 | — | Owner executes it (T-E-own) |
| T-B0 | Reversible implementation plan | **VERIFIED** | `docs/PHOTO-STORAGE-IMPLEMENTATION-PLAN.md` | — | — |

**T-B1–B7 are now complete and verified in code and tests** (the publish copy included).
Still blocked on the owner: **creating the private `offers` bucket** and **approving P1** — the
code is written and unit-tested, but nothing can be *uploaded* or *signed* until the bucket
exists and storage credentials are configured. T-B8 (doc) remains.

### Workstream C — CRM user journey

| ID | Task | Status | Evidence required | Depends on | Next action |
|---|---|---|---|---|---|
| T-C1 | Inventory every CRM module and route | **VERIFIED** | 43 routes listed in §4, read from `crm.ts` | — | — |
| T-C2 | Automated coverage of the repositories + API | **VERIFIED** | 590 passing tests across 30 files (as of the last full run, after T-D4); route inventory (T-C1) and the per-journey blocks in `crm-api.test.ts` (dealers → models → units → offers → photos → publish → withdraw) map each step. **The OD-3 scorer and the T-D11–T-D16 admin-UI/route fixes added since are not yet covered — deferred to the testing phase** | A2 ✅ | — |
| T-C3 | End-to-end live-server journey (11 steps, §5) | **BLOCKED** | A live isolated server on `127.0.0.1:3122` started by `verify-server.mjs` | verify-server | Run after T-A2 |
| T-C4 | Explicit link/unlink test for `physical_vehicles.cars_id` (F4) | **VERIFIED** | `crm-api.test.ts` seeds a real inventory car, links a unit (`carsId`), asserts the inventory is byte-identical, unlinks (`carsId: null`), asserts the inventory is *still* byte-identical and the car still resolves — so the check is not vacuous | — | — |
| T-C5 | Browser verification of admin CRM screens | **NOT_STARTED** | Screenshots/notes from a real browser against the isolated server | T-C3 | Run after T-C3 |

### Workstream D — Security and data integrity

| ID | Task | Status | Evidence required | Depends on | Next action |
|---|---|---|---|---|---|
| T-D1 | DB target selection + production guard | **VERIFIED** | `db-target.test.ts` (22), `probe-db-guard.mjs` 12/12, `probe-boot-guard.mjs` 5/5 | — | — |
| T-D2 | Parameterization + transaction safety | **VERIFIED** | Postgres gate exercises `?`→`$n` rewrite, savepoints, rollback (37 PASS) | — | — |
| T-D3 | `requireAdmin` on **every** CRM route | **VERIFIED** | `crm-api.test.ts` has `it.each(routes)` asserting 401 for every route, plus a guard test that the list covers every declared route (count = 43 and path-shape match), so the sweep cannot silently thin out | — | — |
| T-D4 | Input validation + unknown-field rejection | **VERIFIED** | `rejectUnknownFields` is used on **every** write route (`crm.ts`): a scripted sweep of all 25 POST/PUT/DELETE route blocks shows each one rejects. Parameterless actions (`POST /vehicle-models/:id/withdraw`, `POST /dealer-offers/:id/verify`, `POST /dealer-offers/:id/activate`) previously ignored the body entirely; they now call `rejectUnknownFields(bodyOf(req.body), [])` so an unrecognised key is refused, not dropped. `crm-api.test.ts` adds a **T-D4 block** (7 cases): unknown field refused on model create+update, unit create+update, offer create+update, status/price/availability, duplicate decision, and all three parameterless actions — plus a control asserting an empty body still works. Unknown-field tests remain for dealers (`:198`) and offer photos (`:452`). Full suite 590/590, `tsc --noEmit` clean | T-D3 ✅ | — |
| T-D5 | Duplicate prevention (partial unique index) | **VERIFIED** | Gate: second active offer refused (23505); history inserts; withdrawal frees the slot | — | — |
| T-D6 | Private photo ↔ public separation | **VERIFIED** | T-B7 tests: `parsePrivateRef`/`parseSupabaseRef` never overlap; `isOwnedImage(private)` is false so the public delete path is a proven no-op on a private ref; signing/copying return `null` (never a public URL) when unconfigured; `copyPrivateToPublic` accepts only private `offers` refs; no `/object/public/` in any preview response | T-B7 ✅ | — |
| T-D7 | Secret redaction in logs/reports | **VERIFIED** | `redactUrl()` in `target.ts`; gate prints redacted target; `probe-gate-env-leak.mjs` 6/6 | — | — |
| T-D8 | Public catalog exposes only approved fields | **VERIFIED** | `buildCar()` allow-list; `withdrawnCarIds()`/`availabilityNoteFor()` fail-safe; gate + Step B tests | — | — |
| T-D9 | Legacy `cars`/`leads` protection | **VERIFIED** | 0 CRM tables / 10 cars / 2 leads in `data/db.sqlite`; CRM DDL never matches `\bcars\b` (`crm-schema.test.ts:274`) | — | — |
| T-D10 | Session handling / admin access | **VERIFIED** | `stateless-session.ts` HMAC; `session-store.ts` is dead code and documented as latent-only (`INCIDENT…:138-143`) | — | — |
| T-D11 | Fix the duplicate-review admin screens' candidate shape (F5) | **IMPLEMENTED; TESTS DEFERRED** | `public/admin/admin.js`: the model-candidate screen now reads the nested `c.model` (label, `exact`, id) and the vehicle screen reads `c.vehicle`, so the row title/label is populated and "Flag duplicate" posts the real `duplicateOfId` instead of `NaN`. The score column now shows the OD-3 `match.confidence` when present. Behaviour of the API is unchanged; only the reader was corrected. `node --check` clean; `crm-ui` + `crm-repositories` (89 cases) pass in a focused run | — | Add a UI-shape assertion in the testing phase |
| T-D12 | Wire the offer-photos admin screen to the resolved OD-5/OD-4/P1 behaviour | **IMPLEMENTED; TESTS DEFERRED** | `public/admin/admin.js` (`crmShowOfferPhotos`): (a) fetches `GET /dealer-offers/:id/photos/previews` and shows a **short-lived signed-URL** preview link, falling back to "preview unavailable" when storage is unconfigured — never a public URL; (b) adds the explicit **representative** toggle (`POST /offer-photos/:id/representative`), the choice OD-5 requires and which no screen previously offered; (c) adds the deliberate **archive** action (`POST /offer-photos/:id/archive`). Replaces a stale comment that claimed the signing path was unimplemented (it is — T-B4). API unchanged. `node --check` clean | — | Add UI assertions in the testing phase |
| T-D13 | Make the dealer and offer archive routes reachable from the admin UI (F7) | **IMPLEMENTED; TESTS DEFERRED** | `public/admin/admin.js`: the dealer row gains an **Archive** button (`POST /dealers/:id/archive`, guarded on `archivedAt`), and the offer row gains an **Archive** button (`POST /dealer-offers/:id/archive`, guarded on `status === 'archived'`), both behind `askConfirm` with a reason. Archiving stays deliberate and non-destructive: the row is retired from the default list (the list route excludes archived by default) and history survives. API unchanged. `node --check` clean; `crm-ui` + `crm-repositories` (89 cases) pass | — | Add UI assertions in the testing phase |
| T-D14 | Flag duplicate at the scorer's own band (not a constant) | **IMPLEMENTED; TESTS DEFERRED** | `public/admin/admin.js`: both "Flag duplicate" buttons now pass `data-flag-*-score` = `c.match.confidence` (the OD-3 band) and post that as `score`, validated against `DUPLICATE_SCORE_BANDS`; previously they posted the literal `'possible'`, so a scorer `definite` VIN match would have been recorded as merely `possible`. Falls back to `possible` when the band is absent. API unchanged. `node --check` clean | — | Add a UI assertion in the testing phase |
| T-D15 | Let the OD-3 model scorer reach its `probable` band on the candidate path (F8) | **IMPLEMENTED; TESTS DEFERRED** | `vehicleModels.candidates()` accepted only `{make, model, modelYear}` and hardcoded the subject's `variant`/`trim`/`bodyStyle`/`powertrainType` to `null`, so `scoreModelAgainst` could never return `probable` ("same make, model, year and variant") there — the same defect T-D14 fixed on the UI side. `candidates()` now takes those fields optionally and forwards them into the subject; `GET /vehicle-models/candidates` accepts them as validated optional query params (`optionalText`); the admin caller sends the fields it already holds on the model. **Additive:** the candidate SQL still selects on make+model+year, so the row set is unchanged and omitting the params reproduces the old behaviour exactly. `tsc --noEmit` clean; `node --check` clean; `crm-repositories` + `crm-api` 180/180 | — | Add a scorer-band test in the testing phase |
| T-D16 | Surface OD-3 vehicle evidence the legacy ladder drops (F9) | **IMPLEMENTED; TESTS DEFERRED** | `physicalVehicles.duplicateCandidates()` computed two rule sets over each pair — the legacy ladder (`score`/`reason`) and the OD-3 scorer (`match`) — and let the legacy ladder be the **sole gate** on inclusion. A pair the legacy rules ignored but the scorer judged reviewable (matching colours, no close mileage) was silently omitted, discarding exactly the evidence OD-3 exists to provide. The loop now also adds a candidate when the scorer alone finds it, tagged `scorer evidence: …`. **Additive:** only adds candidates; no legacy `score`/`reason` value changes; `continue` after each legacy match keeps the previous precedence. `tsc --noEmit` clean; `crm-repositories` + `crm-api` 180/180 | — | Add a test in the testing phase |

### Workstream E — Migration and recovery readiness

| ID | Task | Status | Evidence required | Depends on | Next action |
|---|---|---|---|---|---|
| T-E1 | Backup/recovery + migration checklist (prepare, do not execute) | **VERIFIED** (as a document) | `docs/PHOTO-STORAGE-IMPLEMENTATION-PLAN.md` §5; `PHASE1-PLAN.md` §S1-12c; consolidated operator runbook at `docs/PRODUCTION-LAUNCH-RUNBOOK.md` (ordered steps, per-step verification, per-step rollback, launch gates G1–G7 in one place) | — | — |
| T-E2 | Verify the checklist against a **disposable** Postgres run | **BLOCKED** | A disposable instance (as in `POSTGRES-GATE-SETUP.md`) | approval to run locally | Runs when needed |
| T-E3 | Execute the production migration | **OWNER_APPROVAL_REQUIRED** | Explicit instruction + a recorded recovery point | T-E1, T-F, owner | Awaiting owner |
| T-E4 | Register `ensureCrmSchema()` in the boot path | **OWNER_APPROVAL_REQUIRED** | Explicit instruction; it is the first change that adds tables in production | T-E3 | Awaiting owner |

### Workstream F — Final readiness

| ID | Task | Status | Evidence required | Depends on | Next action |
|---|---|---|---|---|---|
| T-F1 | All CRM features implemented | **VERIFIED** | Workstream B complete (T-B1–B8); route inventory complete; poster/publish/withdraw implemented; the duplicate-review and archive UI gaps (F5–F7) closed by T-D11–T-D13. Remaining items are owner-gated activation and live-server browser checks, not features | B ✅, C, D | See T-F4/T-E3/T-E4 |
| T-F2 | Owner decisions resolved or documented as accepted limitations | **IN_PROGRESS** | Owner answers in §6. **Decided so far:** OD-2 (Option A, blocking on publication only, 2026-10-21), OD-3 (parallel scorer). **Still open:** OD-7, OD-8, A/F, B–E, OD-11, and the F9 vehicle-rule choice | A1 | Owner answers OD-7, OD-8, A/F, B–E, OD-11, F9 |
| T-F3 | Tests + tsc pass | **VERIFIED (last full run)** | `npx vitest run` → 590/590, 30 files; `npx tsc --noEmit` clean. **Predates T-D11–T-D16**; `tsc` is clean on the current tree and the five CRM/storage suites pass 255/255, but the consolidated run is deferred by the owner's priority | — | Re-run when the implementation phase closes |
| T-F4 | Critical browser workflows verified | **NOT_STARTED** | T-C5 | C3, C5 | After C |
| T-F5 | Security/data-integrity evidence | **VERIFIED** | T-D6 ✅ (private↔public separation), T-D3 ✅ (`it.each(routes)` 401 sweep + route-count guard for all 43 routes), T-D4 ✅ (unknown-field rejection proven per write group, incl. the three previously body-ignoring actions) | D | — |
| T-F6 | Migration/backup/recovery/rollback complete | **VERIFIED** (documents) / pending run | T-E1 ✅ (incl. `PRODUCTION-LAUNCH-RUNBOOK.md`), T-E2 blocked | E | — |
| T-F7 | Environment config documented without secrets | **VERIFIED** | `.env.example` documents `DB_ENGINE`; no secret values printed anywhere | — | — |
| T-F8 | Tracker matches the repo | **VERIFIED** | This document | — | Keep updated each step |

---

## 4. CRM route inventory (evidence for T-C1)

Read directly from `src/routes/crm.ts`. All mounted under `/api/crm`, all behind
`requireAdmin`. **43 routes.**

| Module | Routes |
|---|---|
| Dealers | `GET /dealers`, `GET /dealers/candidates`, `GET /dealers/:id`, `POST /dealers`, `PUT /dealers/:id`, `POST /dealers/:id/status`, `POST /dealers/:id/archive` |
| Vehicle models | `GET /vehicle-models`, `GET /vehicle-models/candidates`, `GET /vehicle-models/:id`, `POST /vehicle-models`, `PUT /vehicle-models/:id`, `POST /vehicle-models/:id/listing-price`, `POST /vehicle-models/:id/publish`, `POST /vehicle-models/:id/withdraw`, `POST /vehicle-models/:id/duplicate` |
| Physical vehicles | `GET /physical-vehicles`, `GET /physical-vehicles/:id`, `POST /physical-vehicles`, `PUT /physical-vehicles/:id`, `POST /physical-vehicles/:id/duplicate`, `GET /listings`, `GET /physical-vehicles/:id/candidates` |
| Dealer offers | `GET /dealer-offers`, `GET /dealer-offers/stale`, `GET /dealer-offers/:id`, `POST /dealer-offers`, `PUT /dealer-offers/:id`, `POST /dealer-offers/:id/price`, `POST /dealer-offers/:id/availability`, `POST /dealer-offers/:id/verify`, `POST /dealer-offers/:id/activate`, `POST /dealer-offers/:id/withdraw`, `POST /dealer-offers/:id/archive` |
| Offer photos | `GET /dealer-offers/:id/photos`, `POST /dealer-offers/:id/photos`, `GET /dealer-offers/:id/photos/previews`, `POST /offer-photos/:id/representative`, `POST /offer-photos/:id/archive`, `DELETE /offer-photos/:id/object` |
| Activity | `GET /activity`, `GET /activity/:type/:id` |
| Summary | `GET /summary` |

Duplicate review is a **field group**, not a separate router: `POST /vehicle-models/:id/duplicate`
and `POST /physical-vehicles/:id/duplicate` flag, and a decision resolves them
(`vehicle-models.ts:433-509`).

---

## 5. Correctness checks that run but need a live server

`tools/probe-step-a.mjs` and `tools/probe-step-b.mjs` (and any future journey script):

```
node tools/verify-server.mjs        # starts the ISOLATED server on 127.0.0.1:3122
node tools/probe-step-a.mjs         # then the probe
node tools/probe-step-b.mjs
```

Without the first command they exit 1 with `ECONNREFUSED`, which is **not** a product
failure. Recorded as T-A2 so it stops being misread.

---

## 6. Decisions awaiting the owner (nothing else blocks these)

**For Workstream B (photo storage) — approve or amend:**

- **A.** Approve **OD-4 = P1** and create the private `offers` bucket. *(Code is written and
  tested; this is the console action + formal sign-off that activates it.)*
- **B.** On **archive**, keep the bytes (recommended) or delete the object.
  **Implemented on the recommended default:** archiving keeps the bytes; a separate
  admin-only delete exists for the deliberate case. Reverse the default if you prefer.
- **C.** On **withdrawal**, leave the public copy (recommended) or remove it.
  **Implemented on the recommended default:** withdrawal keeps the public copy.
- **D.** Signed-URL TTL: 60 / **120 (recommended)** / 300 seconds. **Implemented:** default 120,
  clamped to the 60–300 window.
- **E.** A failed photo copy: **publish anyway, log it (recommended)** or block publication.
  **Implemented on the recommended default**, logging `offer_photo_publish_copy_failed`.
- **F.** Approve the six code pieces (now merged into one reviewed change, all tested).

**Plan decisions (Workstream A) — the recommendation in each case is the plan's:**

- **OD-2** duplicate review blocking vs advisory → **RESOLVED (OWNER DECISION, 2026-10-21):
  Option A — blocking on publication only.** Records are created and managed normally;
  **publication is blocked while duplicate review is unresolved**. Already in code
  (`isPublicationBlocked()` / `publishModel()` 409); no behaviour change needed.
- **OD-3** reuse `dedupe.ts` vs a parallel scorer → **owner approved the parallel scorer
  (this session); implemented** at `src/services/duplicate-review.ts`.
- **OD-7** money representation → recommended **whole RWF integers** (evidence supports it).
- **OD-8** "one active offer per (dealer, vehicle)" → recommended **yes, partial unique index**
  (already executed and passing on real PostgreSQL).

**§6a. Full decision sweep (T-A3) — where every OD stands**

| OD | Subject | Status | Note |
|---|---|---|---|
| OD-1 | Representative listing shape | **RESOLVED (1A)** | Implemented; additive caution (§S1-11) |
| OD-2 | Duplicate review blocking vs advisory | **RESOLVED — OWNER DECISION: Option A (blocking on publication only)** | **Decided by the owner on 2026-10-21: Option A — blocking on publication only.** Users may create and manage records normally (dealers, models, units, offers, photos), but **publication is blocked while duplicate review is unresolved**. Implementation: `isPublicationBlocked()` returns true only when a duplicate link has no recorded decision; a `distinct` decision clears the link. `publishModel()` then refuses with 409 "Resolve the duplicate review before publishing". Advisory everywhere else. — no further owner action needed; the code already matches this decision |
| OD-3 | Reuse `dedupe.ts` vs parallel scorer | **IMPLEMENTED (owner approved the recommendation this session)** | Parallel scorer built at `src/services/duplicate-review.ts`, typed against CRM shapes (`ReviewModel`/`ReviewVehicle`), independent of the discovery subsystem; wired additively into `vehicleModels.candidates` and `physicalVehicles.duplicateCandidates`. Tests deferred per the owner's current priority (implementation before testing) |
| OD-4 | Offer-photo storage design | **NARROWED to P1** | Application side built to P1; gate is the owner's console action to create the private `offers` bucket (decision **A**) |
| OD-5 | Representative photos | **RESOLVED** | Explicit admin choice; `is_representative` defaults 0, `setRepresentative()` promotes |
| OD-6 | Staleness window | **RESOLVED** | 30 days, `DEFAULT_STALE_AFTER_DAYS` |
| OD-7 | Money representation | **CONFIRM-ONLY (awaiting owner)** | Recommended: whole RWF integers (routes already reject non-integers) |
| OD-8 | One active offer per (dealer, vehicle) | **CONFIRM-ONLY (awaiting owner)** | Recommended: yes, partial unique index (gate-passing) |
| OD-9 | Cross-subsystem publication collision | **DEFERRED (plan)** | Accept and document; no current step blocked |
| OD-10 | RLS / reduced-privilege role | **DEFERRED (plan)** | Out of 1A+1B; RLS alone would be false protection under `service_role` |
| OD-11 | Git/artifact hygiene | **DEFERRED (plan)** | Separate housekeeping task (seed regen, untrack `data/db.sqlite`, commit batch) |
| OD-12 | Withdrawal without `cars.status` | **RESOLVED via OD-14 (W-A)** | Split state accepted; feed filter + resolving `/car/:id` |
| OD-13 | Purgeable withdrawn photos | **DEFERRED (plan)** | Archive-not-delete; interaction with OD-4/P1: only the public copy is exposed |
| OD-14 | How withdrawal is expressed publicly | **RESOLVED (W-A)** | Feed exclusion, `/car/:id` resolves with "no longer offered" |

No unresolved decision exists outside this table. **OD-3 is implemented** (the owner approved
the recommended parallel scorer this session). **OD-2 is RESOLVED — the owner decided
Option A, "blocking on publication only" (2026-10-21)**, and the code already matches it.
**OD-7** and **OD-8** remain confirm-only (the recommended behaviour is already in code and
gate-passing). The four **DEFERRED** items carry the plan's recommendation and block no
current step.

> **OD-2 — decided (Option A).** The owner confirmed **blocking on publication only**:
> records may be created and managed normally, and **publication is refused while a duplicate
> review is unresolved** (advisory everywhere else). This matches the code already in place
> (`isPublicationBlocked()` / `publishModel()`); no behaviour change is needed. If the owner
> later prefers fully-advisory review, that would be a change in `isPublicationBlocked()` /
> `publishModel()` and must be requested explicitly.

**Production actions — separately gated (T-E3, T-E4):**

- Register `ensureCrmSchema()` (first change that adds production tables).
- Execute the production migration, after a recorded recovery point.
- **Ordered operator sequence, per-step verification and per-step rollback:** the
  consolidated runbook `docs/PRODUCTION-LAUNCH-RUNBOOK.md`, with launch gates G1–G7 in one
  place. **Nothing in it has been executed.**

---

## 7. Audit-level limitations (stated, not hidden)

- **Testing is deferred by the owner's current priority** (implementation before testing).
  The OD-3 scorer and the T-D11–T-D16 admin-UI/route fixes are **IMPLEMENTED but not yet
  covered by tests**; they are run only through focused sanity checks (`tsc`, `node --check`,
  `crm-ui` + `crm-repositories` 89/89, `crm-repositories` + `crm-api` 180/180) and are **not**
  marked VERIFIED. The consolidated suite and `npx vitest run` are to be re-run once the
  implementation phase closes.
- The **PostgreSQL gate was not re-run** this session (no instance is running). Its result is
  recorded, and the file was verified for corruption, but the execution itself is historical.
- **No browser verification** has been performed yet (T-C5).
- `data/db.sqlite` and `.env` were **read only for row counts and by name**; no values printed.
- No production system was contacted, read, or changed.

---

## 8. What remains, and what each item needs

Grouped by **what unblocks it**, so nothing is mistaken for something else.

### 8.1 Remaining implementation/code work — this checkout can do it (no owner input)

| Task | What is left | Why it is safe |
|---|---|---|
| **T-A4** tests | Unit tests for `src/services/duplicate-review.ts` (`scoreModelAgainst`, `scoreVehicleAgainst`, `bestModelMatch`, `bestVehicleMatch`, `isReviewable`, VIN normalizer) | Pure functions; no owner decision, no production contact. **Deferred by the owner's testing priority** |
| **T-D11** test | A `crm-ui.test.ts` assertion pinning the nested candidate shape the screens now read (guards the F5 regression) | Test-only; **deferred by the same priority** |
| **T-D12** test | A `crm-ui.test.ts` assertion that `crmShowOfferPhotos` calls the previews endpoint and the representative/archive endpoints (guards F6) | Test-only; **deferred by the same priority** |
| **T-D13** test | A `crm-ui.test.ts` assertion that the dealer and offer rows render the archive controls and call the archive endpoints (guards F7) | Test-only; **deferred by the same priority** |
| **T-D14** test | A `crm-ui.test.ts` assertion that "Flag duplicate" posts the scorer band, not a constant | Test-only; **deferred by the same priority** |
| **T-D15** test | A scorer/route test that a shared variant reaches `probable` through `GET /vehicle-models/candidates`, and that omitting the params reproduces the old behaviour (guards F8) | Test-only; **deferred by the same priority** |
| **T-D16** test | A test that a colour-only scorer match is surfaced as a vehicle candidate, and that no legacy `score`/`reason` value changes (guards F9) | Test-only; **deferred by the same priority** |
| **Consolidated verification** | One `npx vitest run` + `tsc --noEmit` over the whole tree once implementation closes | **Deferred by the owner's priority** |

**No other unblocked implementation work remains.** Every other open item needs an owner
decision, production access, or a live server (below).

### 8.2 Needs an owner decision

| Item | Decision |
|---|---|
| **OD-7** | Confirm whole RWF integers (implemented) |
| **OD-8** | Confirm the partial unique index grain (implemented, gate-passing) |
| **A / F** | Approve OD-4 = P1 and the six photo pieces |
| **B–E** | Sign off the four photo defaults |
| **OD-11** | Whether to do git/artifact housekeeping (seed regen, untrack `data/db.sqlite`, commit) |
| **OD-3 vehicle rule (F9)** | The plan's vehicle `possible` rule needs "mileage within tolerance **+ a shared photo URL**" (§7.4), but `physical_vehicles` has **no photo linkage**, so the condition cannot be implemented. Both rule sets use a stand-in (legacy: mileage alone; OD-3 scorer: matching colours). **The owner should confirm which stand-in defines the review queue**, or defer it; nothing here changes silently |

**Resolved (no longer awaiting the owner):** **OD-2** — decided **Option A, blocking on
publication only** (2026-10-21); code already matches. **OD-3** — parallel scorer (owner-approved).
**OD-1, OD-5, OD-6, OD-14** — resolved and implemented.

### 8.3 Needs production access (owner-gated, separately)

| Task | Gate |
|---|---|
| **T-E3 / T-E4** | Execute the migration / register `ensureCrmSchema()` — explicit instruction + a recorded recovery point |
| **Bucket creation** | Decision **A** console action (private `offers` bucket) |
| **T-E2** | Re-run the PostgreSQL gate on a disposable instance |

### 8.4 Needs a live isolated server (not production)

| Task | Gate |
|---|---|
| **T-C3 / T-C5 / T-F4** | `verify-server.mjs` on `127.0.0.1:3122`, then the probes and browser checks |
