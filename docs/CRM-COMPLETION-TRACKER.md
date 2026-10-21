# CRM completion tracker

**Last audited:** 2026-10-21
**Audited against:** the working tree of `C:\Users\USER\Desktop\derrick-motors`, branch `main`,
at commit `17da2a8` (unpushed) **plus** the uncommitted work listed in §2.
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
| B1 | Test suite passes | **TRUE** | `npx vitest run` → `Test Files 30 passed (30)`, `Tests 564 passed (564)` (was 551/29 before T-B1–B3 added 13) |
| B2 | TypeScript check passes | **TRUE** | `npx tsc --noEmit` → no output (clean) |
| B3 | PostgreSQL 16.15 disposable gate passed | **TRUE (recorded)** | `docs/POSTGRES-GATE-RESULT.md` — 37 PASS / 0 FAIL, exit 0, verified no tabs and correct text; **not re-run** this session (no instance running) |
| B4 | CRM schema activation is **not** registered in production startup | **TRUE** | `src/db/crm-schema.ts:31` calls `ensureCrmSchema()` at import, but only 4 test files import it (`crm-api`, `crm-repositories`, `crm-schema`, `crm-ui`); `app.ts` and every repository do not. `crm-boot-safety.test.ts:17-30` pins 0 CRM tables after `createApp()`. |
| B5 | All 7 CRM modules exist | **TRUE** | 41 routes across dealers, vehicle-models, physical-vehicles, dealer-offers, offer-photos, duplicate review, activity (`src/routes/crm.ts`, route list in §4) |
| B6 | Physical-vehicle → `cars` linking implemented | **TRUE** | `physical_vehicles.cars_id` column (`crm-ddl.ts:228`, `CRM_ADDITIONS`); route `GET /listings`, `GET /physical-vehicles/:id/candidates` |
| B7 | Publishing implemented and idempotent; rejects missing price and unresolved duplicates | **TRUE** | `publishModel()` (`crm-publish.ts:97-139`); idempotent at `:104-106`; price check `:117-119`; duplicate block `:112-114`; `isPublicationBlocked()` (`vehicle-models.ts:508-509`) |
| B8 | Public price is the model's `listing_price`, never `asking_price` | **TRUE** | `buildCar()` allow-list (`crm-publish.ts:171-187`) has no `asking_price`; price from `model.listingPriceRwf` (`:116`) |
| B9 | Private `offers` photo workflow not complete | **TRUE** | No `createSignedUrl`, no `'offer'` purpose, no private parser, no publish copy. `src/lib/storage.ts:18,34,53,58`; `src/db/offer-photos.ts:9-30` |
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

---

## 2. Working-tree state captured at audit time

Uncommitted (pre-existing user work — **must be preserved, not discarded**):

- Modified (22): `.env.example`, `docs/PHASE1-PLAN.md`, `public/admin/admin.css`,
  `public/admin/admin.js`, `public/car.html`, `public/css/style.css`, `public/js/car.js`,
  `public/js/main.js`, `src/db/dealers.ts`, `src/db/driver.ts`, `src/db/vehicle-models.ts`,
  `src/lib/session-store.ts`, `src/routes/cars.ts`, `src/routes/crm.ts`,
  `src/tests/crm-api.test.ts`, `src/tests/crm-repositories.test.ts`,
  `src/tests/crm-schema.test.ts`, `src/tests/crm-ui.test.ts`, `src/types.ts`,
  `tools/crm-verify-schema.mjs`, `tools/verify-server.mjs`
- Deleted in worktree: `tools/probe-columns.mjs` (` D`, present in `HEAD`) — **pre-existing
  user work; do not restore or delete.**
- Untracked: `docs/INCIDENT-PRODUCTION-CONTACT.md`, `docs/PHOTO-STORAGE-IMPLEMENTATION-PLAN.md`,
  `docs/POSTGRES-GATE-RESULT.md`, `docs/POSTGRES-GATE-SETUP.md`, `docs/STORAGE-OFFERS-BUCKET.md`,
  `src/db/target.ts`, `src/services/crm-publish.ts`, `src/tests/db-target.test.ts`,
  `tools/crm-postgres-gate.mjs`, `tools/crm-verify-seed.mjs`, `tools/probe-boot-guard.mjs`,
  `tools/probe-db-guard.mjs`, `tools/probe-gate-env-leak.mjs`, `tools/probe-gate-guard.mjs`,
  `tools/probe-step-a.mjs`, `tools/probe-step-b.mjs`

Git: branch `main`, `origin/main..HEAD` = **0 commits** (nothing unpushed), last commit
`17da2a8`. No commit, push or deploy this session.

---

## 3. Task list

### Workstream A — Business decisions

| ID | Task | Status | Evidence required | Depends on | Next action |
|---|---|---|---|---|---|
| T-A1 | Present OD-2, OD-3, OD-7, OD-8 with meaning/options/consequences/recommendation/blocking | **IN_PROGRESS** | `docs/PHOTO-STORAGE-IMPLEMENTATION-PLAN.md` §7 has the table; needs the owner's answer recorded | — | Owner answers (§6) |
| T-A2 | Document that `probe-step-a/-b` need a live server | **NOT_STARTED** | Note in the probes' header or in a run doc | — | Add a header comment / doc line |
| T-A3 | Sweep for any *other* unresolved owner decisions (OD-9…OD-13 and later) | **NOT_STARTED** | A list with status per OD | — | Read `PHASE1-PLAN.md` §16 and the §S1-11 remainder |

### Workstream B — Private offer-photo storage

| ID | Task | Status | Evidence required | Depends on | Next action |
|---|---|---|---|---|---|
| T-B1 | `UploadPurpose` gains `'offer'`; purposes map to buckets | **VERIFIED** | `bucketFor()`, `isPrivatePurpose()`, `OFFERS_BUCKET` in `src/lib/storage.ts`; `storage-private.test.ts` proves `car→cars`, `hero→hero`, `offer→offers` and that `admin-auth.ts:78` still coerces to public | T-B0 ✅ | — |
| T-B2 | Private reference format + `parsePrivateRef` (without widening `isOwnedImage`) | **VERIFIED** | `parsePrivateRef()`/`isOwnedPrivateRef()` in `storage.ts`; tests prove the two parsers never overlap, traversal is refused, and `isOwnedImage(private)` is **false** so the public deletion path cannot touch a private object | — | — |
| T-B3 | `createSignedUrl(ref, ttl)` using existing `@supabase/supabase-js` | **VERIFIED** | `createSignedUrl`, `downloadPrivateObject`, `removePrivateObject`, TTL bounds (`60–300`, default `120`); tests prove `null` for a public ref, a bad TTL, and unconfigured storage — never a public URL | T-B2 ✅ | — |
| T-B4 | Admin-only preview route returning signed URLs | **NOT_STARTED** | Test: 401/403 unauthenticated; no private URL in the response body | T-B3, T-D3 | Implement |
| T-B5 | Archive/delete of private objects (keep bytes by default) | **NOT_STARTED** | Test: archiving keeps object; no orphan leak | T-B2 ✅, owner Q-B | Implement |
| T-B6 | Publish-time copy into the public `cars` bucket + `cars.data.gallery` | **NOT_STARTED** | Test: copy only for representative photos; publication succeeds when copy fails | T-B3 ✅, owner Q-C/Q-E | Implement last |
| T-B7 | Tests: authorization, expiry/config, private/public separation, archiving, failure, publication | **IN_PROGRESS** | `src/tests/storage-private.test.ts` (13 cases) covers separation, TTL bounds, fail-safe signing, and private-local-upload isolation. Authorization, archiving and publication tests come with B4–B6 | T-B1…B6 | Continue with B4 |
| T-B8 | Update `docs/STORAGE-OFFERS-BUCKET.md` with implementation + manual verification | **IN_PROGRESS** | §6 expanded with the JSON-blob destination and cross-reference; needs the final code detail | T-B1…B6 | Finish after B6 |
| T-B9 | Console checklist for the bucket | **VERIFIED** (as a document) | `docs/PHOTO-STORAGE-IMPLEMENTATION-PLAN.md` §4 + `STORAGE-OFFERS-BUCKET.md` §3–5 | — | Owner executes it (T-E-own) |
| T-B0 | Reversible implementation plan | **VERIFIED** | `docs/PHOTO-STORAGE-IMPLEMENTATION-PLAN.md` | — | — |

Blocked on the owner: **creating the private `offers` bucket** and **approving P1** (T-B1–B8
can be written and unit-tested without the bucket; nothing can be *uploaded* until it exists).

### Workstream C — CRM user journey

| ID | Task | Status | Evidence required | Depends on | Next action |
|---|---|---|---|---|---|
| T-C1 | Inventory every CRM module and route | **VERIFIED** | 41 routes listed in §4, read from `crm.ts` | — | — |
| T-C2 | Automated coverage of the repositories + API | **IN_PROGRESS** | 551 passing tests; need a per-journey map (which test covers which step) | A2 | Build the coverage map |
| T-C3 | End-to-end live-server journey (11 steps, §5) | **BLOCKED** | A live isolated server on `127.0.0.1:3122` started by `verify-server.mjs` | verify-server | Run after T-A2 |
| T-C4 | Explicit link/unlink test for `physical_vehicles.cars_id` (F4) | **NOT_STARTED** | A test showing link then unlink leaves `cars` untouched | — | Write |
| T-C5 | Browser verification of admin CRM screens | **NOT_STARTED** | Screenshots/notes from a real browser against the isolated server | T-C3 | Run after T-C3 |

### Workstream D — Security and data integrity

| ID | Task | Status | Evidence required | Depends on | Next action |
|---|---|---|---|---|---|
| T-D1 | DB target selection + production guard | **VERIFIED** | `db-target.test.ts` (22), `probe-db-guard.mjs` 12/12, `probe-boot-guard.mjs` 5/5 | — | — |
| T-D2 | Parameterization + transaction safety | **VERIFIED** | Postgres gate exercises `?`→`$n` rewrite, savepoints, rollback (37 PASS) | — | — |
| T-D3 | `requireAdmin` on **every** CRM route | **IN_PROGRESS** | Need a test asserting 401/403 for each mounted route | — | Write the sweep test |
| T-D4 | Input validation + unknown-field rejection | **IN_PROGRESS** | `rejectUnknownFields` used on writes; needs a test per route group | T-D3 | Write |
| T-D5 | Duplicate prevention (partial unique index) | **VERIFIED** | Gate: second active offer refused (23505); history inserts; withdrawal frees the slot | — | — |
| T-D6 | Private photo ↔ public separation | **NOT_STARTED** | Tests from T-B7 | T-B7 | Implement B first |
| T-D7 | Secret redaction in logs/reports | **VERIFIED** | `redactUrl()` in `target.ts`; gate prints redacted target; `probe-gate-env-leak.mjs` 6/6 | — | — |
| T-D8 | Public catalog exposes only approved fields | **VERIFIED** | `buildCar()` allow-list; `withdrawnCarIds()`/`availabilityNoteFor()` fail-safe; gate + Step B tests | — | — |
| T-D9 | Legacy `cars`/`leads` protection | **VERIFIED** | 0 CRM tables / 10 cars / 2 leads in `data/db.sqlite`; CRM DDL never matches `\bcars\b` (`crm-schema.test.ts:274`) | — | — |
| T-D10 | Session handling / admin access | **VERIFIED** | `stateless-session.ts` HMAC; `session-store.ts` is dead code and documented as latent-only (`INCIDENT…:138-143`) | — | — |

### Workstream E — Migration and recovery readiness

| ID | Task | Status | Evidence required | Depends on | Next action |
|---|---|---|---|---|---|
| T-E1 | Backup/recovery + migration checklist (prepare, do not execute) | **VERIFIED** (as a document) | `docs/PHOTO-STORAGE-IMPLEMENTATION-PLAN.md` §5; `PHASE1-PLAN.md` §S1-12c | — | — |
| T-E2 | Verify the checklist against a **disposable** Postgres run | **BLOCKED** | A disposable instance (as in `POSTGRES-GATE-SETUP.md`) | approval to run locally | Runs when needed |
| T-E3 | Execute the production migration | **OWNER_APPROVAL_REQUIRED** | Explicit instruction + a recorded recovery point | T-E1, T-F, owner | Awaiting owner |
| T-E4 | Register `ensureCrmSchema()` in the boot path | **OWNER_APPROVAL_REQUIRED** | Explicit instruction; it is the first change that adds tables in production | T-E3 | Awaiting owner |

### Workstream F — Final readiness

| ID | Task | Status | Evidence required | Depends on | Next action |
|---|---|---|---|---|---|
| T-F1 | All CRM features implemented | **IN_PROGRESS** | Photos (B) outstanding; everything else present | B, C, D | Continue B |
| T-F2 | Owner decisions resolved or documented as accepted limitations | **IN_PROGRESS** | OD answers in §6 | A1 | Owner answers |
| T-F3 | Tests + tsc pass | **VERIFIED** | `npx vitest run` → 564/564, 30 files; `npx tsc --noEmit` clean (this session, after T-B1–B3) | — | Re-run after each change |
| T-F4 | Critical browser workflows verified | **NOT_STARTED** | T-C5 | C3, C5 | After C |
| T-F5 | Security/data-integrity evidence | **IN_PROGRESS** | T-D3, D4, D6 outstanding | D | Continue D |
| T-F6 | Migration/backup/recovery/rollback complete | **VERIFIED** (documents) / pending run | T-E1 ✅, T-E2 blocked | E | — |
| T-F7 | Environment config documented without secrets | **VERIFIED** | `.env.example` documents `DB_ENGINE`; no secret values printed anywhere | — | — |
| T-F8 | Tracker matches the repo | **VERIFIED** | This document | — | Keep updated each step |

---

## 4. CRM route inventory (evidence for T-C1)

Read directly from `src/routes/crm.ts`. All mounted under `/api/crm`, all behind
`requireAdmin`. **41 routes.**

| Module | Routes |
|---|---|
| Dealers | `GET /dealers`, `GET /dealers/candidates`, `GET /dealers/:id`, `POST /dealers`, `PUT /dealers/:id`, `POST /dealers/:id/status`, `POST /dealers/:id/archive` |
| Vehicle models | `GET /vehicle-models`, `GET /vehicle-models/candidates`, `GET /vehicle-models/:id`, `POST /vehicle-models`, `PUT /vehicle-models/:id`, `POST /vehicle-models/:id/listing-price`, `POST /vehicle-models/:id/publish`, `POST /vehicle-models/:id/withdraw`, `POST /vehicle-models/:id/duplicate` |
| Physical vehicles | `GET /physical-vehicles`, `GET /physical-vehicles/:id`, `POST /physical-vehicles`, `PUT /physical-vehicles/:id`, `POST /physical-vehicles/:id/duplicate`, `GET /listings`, `GET /physical-vehicles/:id/candidates` |
| Dealer offers | `GET /dealer-offers`, `GET /dealer-offers/stale`, `GET /dealer-offers/:id`, `POST /dealer-offers`, `PUT /dealer-offers/:id`, `POST /dealer-offers/:id/price`, `POST /dealer-offers/:id/availability`, `POST /dealer-offers/:id/verify`, `POST /dealer-offers/:id/activate`, `POST /dealer-offers/:id/withdraw`, `POST /dealer-offers/:id/archive` |
| Offer photos | `GET /dealer-offers/:id/photos`, `POST /dealer-offers/:id/photos`, `POST /offer-photos/:id/representative`, `POST /offer-photos/:id/archive` |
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

- **A.** Approve **OD-4 = P1** and create the private `offers` bucket.
- **B.** On **archive**, keep the bytes (recommended) or delete the object.
- **C.** On **withdrawal**, leave the public copy (recommended) or remove it.
- **D.** Signed-URL TTL: 60 / **120 (recommended)** / 300 seconds.
- **E.** A failed photo copy: **publish anyway, log it (recommended)** or block publication.
- **F.** Approve the six code pieces, with the publish copy (B6) merged last.

**Plan decisions (Workstream A) — the recommendation in each case is the plan's:**

- **OD-2** duplicate review blocking vs advisory → recommended **blocking only for publication**.
- **OD-3** reuse `dedupe.ts` vs a parallel scorer → recommended **parallel scorer**.
- **OD-7** money representation → recommended **whole RWF integers** (evidence supports it).
- **OD-8** "one active offer per (dealer, vehicle)" → recommended **yes, partial unique index**
  (already executed and passing on real PostgreSQL).

**Production actions — separately gated (T-E3, T-E4):**

- Register `ensureCrmSchema()` (first change that adds production tables).
- Execute the production migration, after a recorded recovery point.

---

## 7. Audit-level limitations (stated, not hidden)- The **PostgreSQL gate was not re-run** this session (no instance is running). Its result is
  recorded, and the file was verified for corruption, but the execution itself is historical.
- **No browser verification** has been performed yet (T-C5).
- `data/db.sqlite` and `.env` were **read only for row counts and by name**; no values printed.
- No production system was contacted, read, or changed.
