# Production launch runbook — CRM (Phase 1A+1B)

**Status: NOT EXECUTED.** This is an operator runbook: the ordered steps to take the CRM
to production, with the verification that proves each step worked and the rollback for
each step. **Nothing in it has been run, and none of it may be run until the owner
explicitly instructs it** (§0, gate G1).

It **references** the detailed documents rather than restating them:

| Detail | Where it lives |
|---|---|
| Schema added by activation (six tables + one column) | `docs/PHOTO-STORAGE-IMPLEMENTATION-PLAN.md` §5 |
| The activation sequence in full | `docs/PHASE1-PLAN.md` §S1-12c |
| Backup / recovery checklist | `docs/PHOTO-STORAGE-IMPLEMENTATION-PLAN.md` §5; `docs/PHASE1-PLAN.md` §10.3 |
| PostgreSQL gate (result + setup) | `docs/POSTGRES-GATE-RESULT.md`; `docs/POSTGRES-GATE-SETUP.md` |
| Private `offers` bucket procedure | `docs/STORAGE-OFFERS-BUCKET.md` §3–5 |
| Owner decisions A–F and OD-2/3/7/8 | `docs/PHOTO-STORAGE-IMPLEMENTATION-PLAN.md` §7; `docs/PHASE1-PLAN.md` §16 |
| Pending decisions sweep | `docs/CRM-COMPLETION-TRACKER.md` §6, §6a |

---

## 0. Launch-blocking gates (all must be open before step 1)

| Gate | What it is | State | Owner action |
|---|---|---|---|
| **G1** | Explicit instruction to proceed with the launch | **OPEN** | Say "go" for steps 0–5 |
| **G2** | PostgreSQL gate re-run green (`crm-postgres-gate.mjs`) | Cleared historically (37 PASS, `POSTGRES-GATE-RESULT.md`); **re-run required** if schema or `driver.ts` changed | Run step 1 on a disposable instance |
| **G3** | Decision **A** — OD-4 = P1, create the private `offers` bucket | **OPEN** | Console action (`STORAGE-OFFERS-BUCKET.md` §4) |
| **G4** | Decisions **B–F** (archive keeps bytes / withdrawal keeps public copy / TTL 120s / fail-soft copy / approve six pieces) | Defaults implemented; **formal sign-off pending** | Confirm or amend |
| **G5** | Decisions **OD-7, OD-8** — **OD-2 is DECIDED** (owner, 2026-10-21: Option A, blocking on publication only) and **OD-3 is implemented** (parallel scorer; `src/services/duplicate-review.ts`) | **OPEN** (OD-2 and OD-3 done) | Confirm or explicitly defer OD-7, OD-8 |
| **G6** | Recovery point recorded (backup/PITR timestamp) | **OPEN** | Read Supabase backup setting in console; note the timestamp |
| **G7** | Current deployed build (commit) noted for revert | **OPEN** | Record it before changing anything |

**Photo storage is not on the critical path.** Steps 1–5 publish listings **without** any
photo. G3 and G4 gate the *photo* pieces only; G5 gates publication *rules* (OD-7 integers
already enforced, OD-8 index already built — **OD-2 is decided** as Option A, blocking on
publication only, and **OD-3 is implemented**, so only OD-7 and OD-8 remain to confirm). A
publication-only launch can proceed with G1, G2, G5, G6, G7 open — G3/G4 only when photos
are to be published.

---

## 1. Step 0 — Prerequisites (owner, before touching production)

- [ ] **G6** Confirm the Supabase project's backup/PITR setting in the console; note the
      timestamp. *(Cannot be read from this checkout — owner check.)*
- [ ] **G7** Note the commit currently deployed, so a revert has a target.
- [ ] Snapshot the **public listing state**: count of `cars` rows and their ids, so the
      post-change diff is provable.
- [ ] **G5** Answer or defer **OD-7, OD-8** (they shape what publication permits).
      **OD-2 is decided** (Option A, blocking on publication only) and **OD-3 is done**
      (parallel scorer implemented); neither needs an answer.
- [ ] **(photos only)** **G3/G4**: create the private `offers` bucket (`STORAGE-OFFERS-BUCKET.md` §4)
      and sign off B–F.
- [ ] Confirm `data/db.sqlite` here is **not** the production store — it is the local dev
      DB. Never use it as a production backup.

**Verify:** the backup timestamp, the deployed commit and the `cars` row count are written
down somewhere the operator can compare against later.

---

## 2. Step 1 — Clear the PostgreSQL gate (the gate for step 2)

Run against a **disposable** PostgreSQL 15/16 only — never Supabase, never production. The
gate refuses any non-loopback host and refuses Supabase unconditionally (allowlist in
`docs/POSTGRES-GATE-SETUP.md`).

```powershell
$env:DATABASE_URL='postgres://postgres:<throwaway-disposable-only>@127.0.0.1:55432/crm_gate'   # DISPOSABLE only
node tools/crm-postgres-gate.mjs
Remove-Item Env:DATABASE_URL
```

The gate never reads `.env`; it reads only `DATABASE_URL`, and `tools/probe-gate-env-leak.mjs`
proves a production URL cannot leak in.

**Verify:** exit code `0` and every line `PASS`. The gate `ROLLBACK`s, so nothing persists.

**Fail → stop.** Do not proceed to step 2 if the re-run fails. **No production impact:** the
gate runs in its own disposable database.

---

## 3. Step 2 — Register the schema (additive, in code, deployable)

Today `src/db/crm-schema.ts` is imported **only by tests**. Registration is **one import in
the boot path**. On registration it creates **six new tables** (`dealers`, `vehicle_models`,
`physical_vehicles`, `dealer_offers`, `offer_photos`, `activity_events`) and adds **one
column** (`physical_vehicles.cars_id`) — all `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE … ADD COLUMN`.
**Nothing existing is dropped or altered.**

- [ ] Add the import to the boot path (`src/app.ts` / `src/index.ts`).
- [ ] Deploy.
- [ ] Confirm on startup the DDL ran without error; re-running is a no-op.

**Verify (immediately after):**

- [ ] `/api/cars` returns the **same rows and field set** as the snapshot — no
      `availabilityNote`, no `withdrawn`, no `gallery` additions. *(The single most
      important check: it proves the fail-safe read path holds in production.)*
- [ ] The admin CRM screens load.
- [ ] **No model is published yet**, so the public site is unchanged.

**Rollback:** remove the import; the additive tables stay in the database, unused. **No
down-migration exists** (C35) and none is needed — nothing destructive was done.

---

## 4. Step 3 — First real publication, deliberately, one listing

Photo publication is deliberately **not** part of this step unless G3/G4 are open.

- [ ] Create one real model → set its listing price (whole RWF) → publish.

**Verify:**

- [ ] Exactly **one** `cars` row was added.
- [ ] The public price equals `listing_price_rwf`, never `asking_price`.
- [ ] The caution appears **only** if the representative offer is stale.
- [ ] Withdraw it: it leaves the feed, and `/car/:id` still resolves with the
      "no longer offered" state (OD-14/W-A).

**Rollback:** withdraw the model (removes it from the feed, **keeps** the record). Never
delete the `cars` row.

**(photos only, G3/G4 open) publish-time copy check:**

- [ ] The chosen representative photo is copied into the public `cars` bucket and written
      into `cars.data.image`/`cars.data.gallery`; the private original stays private.
- [ ] If the copy fails, publication still stands and `offer_photo_publish_copy_failed` is logged
      (fail-soft, decision E).
- [ ] Rollback of a published photo: revert the `cars` row's `image`/`gallery` and remove the
      copied object from the public bucket. The private original is retained, so the decision
      is reversible without re-upload.

---

## 5. Rollback summary (one row per step)

| Step | Reversible by | Data loss? |
|---|---|---|
| 0 (prereqs) | Nothing to undo | None |
| 1 (gate) | Nothing to undo — ran in a disposable DB and `ROLLBACK`ed | None |
| 2 (schema registration) | Remove the import; additive tables stay unused | None |
| 3 (first publication) | Withdraw the model (record kept, feed cleared) | None |
| 3 (published photo) | Revert `cars` `image`/`gallery`; remove the public copy | None (private original kept) |
| Emergency | Redeploy the previous build (G7). Safe whether CRM tables are absent **or** present-but-empty | None |

**Recovery limit, stated plainly:** there is no versioned migration framework and no
down-migration tooling (`PHASE1-PLAN.md` §10.1). The only real protection is that the
change is **additive only** — that is why the plan refuses to alter `cars`/`leads`. **Never
run a destructive command against the production database to "undo" a step.**

---

## 6. What this runbook does not do

- It does not itself execute anything, approve any decision, or open any gate.
- It does not touch `data/db.sqlite`, `.env`, or any production system.
- It does not replace `docs/PHASE1-PLAN.md` §S1-12c (the authoritative sequence) or
  `docs/STORAGE-OFFERS-BUCKET.md` §4 (the bucket procedure); it is the operator's ordered
  view of them with the launch gates in one place.
