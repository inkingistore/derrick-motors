# Private offer-photo storage — implementation plan (OD-4 / P1)

**Status: PLAN ONLY. NOTHING IMPLEMENTED, NOTHING CREATED, NOTHING EXECUTED.**
This document is a proposal for review. It writes no code, creates no bucket, touches
no production record, and does not register the CRM schema.

It is the detailed plan behind item 2 of the owner's instruction, and it is designed to
be **independently reversible**: every step can be abandoned by reverting a commit,
flipping a flag, or doing nothing at all, and no step alters an existing table or row.

---

## 0. What was reviewed, and what the review found

Reviewed against the current working tree:

- `docs/POSTGRES-GATE-RESULT.md`
- `docs/STORAGE-OFFERS-BUCKET.md`
- `src/db/offer-photos.ts`, `src/lib/storage.ts`, `src/services/crm-publish.ts`,
  `src/routes/crm.ts`, `src/db/crm-ddl.ts`, `src/db/crm-schema.ts`, `src/db/cars.ts`,
  `src/routes/cars.ts`, `src/tests/crm-boot-safety.test.ts`

### Findings

| # | Finding | Where | Severity |
|---|---|---|---|
| R1 | **`docs/POSTGRES-GATE-RESULT.md` was corrupted by its own generation step** — a literal TAB replaced a `t` (`NOT <TAB>rust`), and two words were split across lines (`(\r\n` + `efusedBy()`). **Fixed** by rewriting the file with a file-write tool instead of shell interpolation. | `POSTGRES-GATE-RESULT.md:8,32-33` (pre-fix) | Doc only; content was otherwise faithful (37 PASS / 0 FAIL, verified) |
| R2 | **`docs/STORAGE-OFFERS-BUCKET.md` is accurate** on every claim I re-checked: `OBJECT_RE` matches only `/object/public/` (`storage.ts:34`), the bucket is chosen by prefix (`:53`), `upload()` returns a public URL (`:58`), and `offer-photos.ts` never builds/signs/copies. Its §6 "five remaining code pieces" is **correct but incomplete** — it misses that the reference is stored inside a `TEXT` column and that deletion/archival of the object needs a private-aware path. This plan adds those. | `STORAGE-OFFERS-BUCKET.md:118-141` | Doc completeness |
| R3 | **The destination of a publish-time copy is a JSON blob, not a column.** `cars` is `(id INTEGER, data TEXT)` (`src/db/schema.ts:12`); the gallery lives at `cars.data.gallery` and the main photo at `cars.data.image` (`src/types.ts:61`, `src/routes/cars.ts:215-227`). So "copy into the public bucket" means: upload bytes → get a public URL → **write that URL into the JSON blob via `db.cars.update()`**. Any plan that assumes a `gallery` column would fail. | `src/db/cars.ts:28-32` | Design-critical |
| R4 | **`publishModel()` currently writes no photos at all.** `buildCar()` (`crm-publish.ts:171-187`) is an explicit allow-list and omits `image`/`gallery`. So today a published listing has **no photo** even if representative photos exist. The copy step below is therefore genuinely new behaviour, not a wiring change. | `crm-publish.ts:171-187` | Design-critical |
| R5 | **`src/db/crm-schema.ts:31` calls `ensureCrmSchema()` at module load.** So "registering the schema" is precisely *importing that module from the boot path*. It is imported today only by 4 test files (`crm-api`, `crm-repositories`, `crm-schema`, `crm-ui`) — **not** by `app.ts` or any repository. `crm-boot-safety.test.ts` pins that. Nothing about photos changes this, and this plan does not touch it. | `crm-schema.ts:31`, `crm-boot-safety.test.ts:17-30` | Confirms the gate |
| R6 | **`removeStoredImage()` silently no-ops on a private reference.** `isOwnedImage()` (`storage.ts:71-75`) returns true only for `/images/cars|hero/` or an HTTP URL matching the **public** pattern. A private bucket reference would be treated as "not ours" and **never deleted** — a leak of orphaned objects, not of privacy. | `storage.ts:71-75,119-132` | Correctness |
| R7 | **Two stale lines in `docs/PHASE1-PLAN.md` §S1-12c.** Line 1912 shows a placeholder credential `postgres:postgres` in the *examples* (the real run used a throwaway password and never printed it), and line 1916's "If it cannot be run … compatibility is unproven" contradicts line 1901's "gate is CLEARED". **Correction proposed, not applied** — see §7. | `PHASE1-PLAN.md:1912,1916` | Doc accuracy |

**No contradiction between the two documents and the implementation was found beyond
the above.** The privacy property asserted in both — that no photo can be disclosed by
the code that exists today — holds by construction.

---

## 1. Design, restated in one paragraph

Bytes are uploaded to a **private** bucket; the database stores only an **opaque
reference**; an admin views a photo through a **short-lived signed URL** minted on
demand; a photo becomes public **only** when an admin has (a) explicitly marked it
representative (OD-5, already implemented) **and** (b) published the model, at which
point a **deliberate copy** places the chosen bytes in the existing public `cars`
bucket and records the resulting public URL on the `cars` row. Archiving removes the
photo from the working set and from publication candidacy without deleting the row;
the private object itself is retained while the row exists, so the decision history
stays reconstructable.

**Guardrails this plan must not break:**

- `asking_price` never becomes a public price; dealer identity never reaches `cars`.
- `cars.status` is never written; withdrawal keeps the row.
- No automatic publishing, no automatic merge, no delete-instead-of-archive.
- BEV-only scope; no retail pricing automation.
- The public read path stays **fail-safe** when the CRM tables are absent.

---

## 2. Proposed implementation — six pieces, each independently revertible

All pieces live in normal application code. **None of them registers the schema**, and
none of them changes an existing table.

### Piece 1 — `UploadPurpose` gains `'offer'`, and purposes map to buckets

**File:** `src/lib/storage.ts`

- Widen `UploadPurpose` from `'car' | 'hero'` to `'car' | 'hero' | 'offer'`.
- Replace the hardcoded `name.startsWith('hero-') ? 'hero' : 'cars'` (`:53`) with an
  explicit `bucketFor(purpose)` map: `car → cars`, `hero → hero`, `offer → offers`.
- `storeUpload()` gains the target bucket and, for `'offer'`, returns a **private
  reference** in the form `offers/<name>` (a **bucket-relative object path**, not a
  URL) — see Piece 2.

**Reversibility:** purely internal. Revert the file and the bucket choice returns.

### Piece 2 — A private reference format, and a parser for it

**File:** `src/lib/storage.ts`

- Keep `parseSupabaseRef()` (`:34-41`) **unchanged** so public-URL handling — used by
  `cars` gallery deletion and hero replacement — cannot regress.
- Add `parsePrivateRef(ref)` that recognises the private form (`<bucket>/<name>`, with
  the bucket required to be `offers`) and returns `{ bucket, name }`, or `null`.
- `isOwnedImage()` (`:71-75`) **must not** start treating a private reference as
  publicly owned, because that function gates public-URL deletion. Instead add a
  separate `isOwnedPrivateRef(ref)`.

**Why a distinct format rather than a private URL:** a URL minted for a private object
expires; storing one would store something that rots. A bucket-relative path is stable
and is unambiguous about its own privacy.

**Reversibility:** additive functions; reverting removes them.

### Piece 3 — A short-lived signed-URL function

**File:** `src/lib/storage.ts`

- Add `createSignedUrl(ref: string, ttlSeconds: number): Promise<string | null>`.
- It calls `client.storage.from(bucket).createSignedUrl(name, ttl)` using the
  **already-present** `@supabase/supabase-js` client — **no new dependency**.
- Guards: refuse a non-private ref; refuse a TTL outside a small allow-list of short
  values (proposed: **60–300 seconds**, default **120**); return `null` (never a
  permanent URL) when storage is not configured, so a local run degrades to "no
  preview" rather than a broken public link.
- When storage is **not** configured, or the ref is not private, return `null` — never a
  public URL. This is the property that makes "admin-only display" true.

**Reversibility:** additive function.

### Piece 4 — One admin-only route that returns signed URLs

**File:** `src/routes/crm.ts`

- Add `GET /api/crm/dealer-offers/:id/photos/previews` (behind the existing
  `requireAdmin`).
- It lists the offer's non-archived photos, mints a **short-lived** signed URL for each
  private reference, and returns `{ photos: [{ id, url: null, previewUrl, expiresIn }] }`.
- **It never returns the private reference as a usable URL**, and it never returns a
  public URL. The stored `url` field stays opaque.
- The existing `GET /api/crm/dealer-offers/:id/photos` (`:849-858`) is **unchanged**, so
  no current behaviour moves.

**Reversibility:** one new route; remove it and nothing else changes.

### Piece 5 — Archival and deletion that understand private refs

**Files:** `src/db/offer-photos.ts`, `src/lib/storage.ts`

- `offerPhotos.archive()` already sets `archived_at` and clears
  `is_representative = 0` (`:198-216`) — **unchanged**. Archiving never deletes the
  object, so the record survives.
- Add an explicit, separate `removeStoredPrivateRef(ref)` used **only** by a new
  admin route `DELETE /api/crm/offer-photos/:id/object` (proposed), which deletes the
  **object** while keeping the row archived. This is an **owner decision** (see §7,
  Q-B) because the archive-never-delete principle argues for retaining bytes.
- Fix R6 by making the private path explicit rather than by widening
  `isOwnedImage()`.
- **No `cars`-gallery behaviour changes.**

**Reversibility:** additive; the row-level archive path is untouched.

### Piece 6 — The publish-time copy (the only public disclosure point)

**File:** `src/services/crm-publish.ts` (plus a small helper in `src/lib/storage.ts`)

This is the **single** place a private photo may become public, and it must be
**deliberate and admin-triggered**.

- A new `copyPublicPhotos(model, carId, actor)` runs **inside** `publishModel()`, after
  `cars.insert()` and `markPublished()`.
- It reads only `offerPhotos.representativeFor(offerId)` — i.e. photos the admin
  explicitly promoted (OD-5). **No other source**, so nothing is inherited.
- For each such photo: **download** the private object, **upload** it to the public
  `cars` bucket, and write the resulting public URL into the `cars` row's JSON blob via
  `db.cars.update(carId, { ...car, gallery, image })` (R3, R4).
- It writes **nothing** to `cars` unless at least one representative photo exists, so a
  published listing with no chosen photo is byte-for-byte what it is today.
- **If the copy fails, publication still succeeds** — a missing photo must never block
  a listing, mirroring how the read path is fail-safe. The failure is logged as an
  activity event (`offer_photo_publish_copy_failed`) so it is visible, not silent.
- **It never copies a photo that is not representative, archived, or belonging to a
  different model.** The model→unit→offer→photo join is followed explicitly.
- **Withdrawal does not un-copy** a public object, because the public listing is kept
  and only excluded from the feed (OD-14 / W-A). Removing the public copy on withdrawal
  is a separate owner decision (see §7, Q-C).

**Reversibility:** revert the file; publication returns to writing no photos (today's
behaviour). Any public object already written remains, and is tracked by the `cars` row.

---

## 3. What this plan deliberately does NOT do

- It does **not** register `ensureCrmSchema()` (R5). That stays owner-gated.
- It does **not** create the bucket. That is §4, an owner console action.
- It does **not** alter `cars`, `leads`, or any existing table. Piece 6 writes into the
  **existing** `cars.data` JSON blob, which is normal application data, not schema.
- It does **not** add `offer_photos.url` to `CRM_ADDITIONS`, because the column already
  exists (`crm-ddl.ts:185`) and stores an opaque reference.
- It does **not** make anything public automatically.
- It does **not** introduce a new npm dependency.

---

## 4. Supabase Console checklist — create and verify the private `offers` bucket

**Not executed. Do not run this until you have approved OD-4 = P1.**

Pre-checks:

- [ ] Confirm you are in the **correct project** (match `SUPABASE_URL`'s project ref).
- [ ] Confirm the `cars` and `hero` buckets are **untouched** — the public site depends on `cars`.

Create:

- [ ] Storage → **New bucket**.
- [ ] Name: exactly **`offers`**, lowercase.
- [ ] **Public bucket: OFF.** Leave the toggle **disabled**. This is the whole design.
- [ ] Copy the file-size limit from `cars` (so the two agree).
- [ ] If offered, restrict MIME types to `image/jpeg,image/png,image/webp`.
- [ ] Create.
- [ ] Add **no policies**, and **no** public read. Leave it private.

Verify (do these, do not assume):

- [ ] Bucket settings show it as **not public**.
- [ ] Upload a throwaway `_privacy-check.jpg`, copy its URL, fetch it in a private/
      incognito window where you are **not** signed in to Supabase.
      **Expected: `400`/`403` (denied).** If the bytes come back, the bucket is public —
      **stop and fix the setting.**
- [ ] Confirm nothing grants the **`anon`** role read on `offers` (Storage policies →
      `storage.objects`, scoped by `bucket_id`).
- [ ] Confirm the **service-role key** remains server-only (never in the browser bundle).
- [ ] Delete `_privacy-check.jpg`.
- [ ] Sign-off: the two facts — **anonymous denied**, **admin (signed) allowed** — are
      recorded as the evidence that C4 holds.

Do-nots: no public read policy; no rename/modify of `cars`/`hero`; no "temporarily
public to test"; no credential pasted into chat, issue or this document.

---

## 5. Production backup and recovery checklist

**Not executed. This is a checklist to follow, not a record of one.**

**What schema change would actually occur.** Turning the CRM on registers
`CRM_DDL` + `CRM_ADDITIONS` (`crm-schema.ts:21-27`). That creates **six new tables**
(`dealers`, `vehicle_models`, `physical_vehicles`, `dealer_offers`, `offer_photos`,
`activity_events`) and adds **one column** (`physical_vehicles.cars_id`) via the
additive loop — all `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE … ADD COLUMN`.
**Nothing existing is dropped or altered.** The photo storage adds **no schema change at
all**: the bucket is not a table, and `offer_photos.url` already exists.

Before any production action:

- [ ] Confirm the Supabase project's **backup / PITR** setting in the console and note
      the timestamp. *(Cannot be read from this checkout — owner check.)*
- [ ] Record a **recovery point** (the exact point in time you would restore to).
- [ ] Note the current **deployed build** (commit) that a revert would return to.
- [ ] Snapshot the **current public listing state** (count of `cars` rows and their
      ids) so a later diff is provable.
- [ ] Confirm `data/db.sqlite` here is **not** the production store (it is the local
      dev DB; production is the Supabase database). Do not use it as a production backup.

After the schema is registered (Step 3 of `docs/PHASE1-PLAN.md` §S1-12c):

- [ ] `/api/cars` returns the **same rows and field set** as before the change — no
      `availabilityNote`, no `withdrawn`, no `gallery` additions.
- [ ] The admin CRM screens load.
- [ ] No model is published, so the public site is unchanged.

Rollback, by step, matching `docs/PHASE1-PLAN.md` §S1-12c:

- [ ] **Schema registration:** stop importing `crm-schema.ts` from the boot path. The
      additive tables stay in the database, unused. **No down-migration exists** (C35),
      and none is needed because nothing destructive was done.
- [ ] **First publication:** withdraw the model (removes it from the feed, keeps the
      `cars` row). Never delete the row (§7.6).
- [ ] **A published photo:** revert the `cars` row's `gallery`/`image` and remove the
      copied object from the public `cars` bucket. Because the private original is
      retained, the decision is reversible without re-upload. *(Depends on §7 Q-C.)*
- [ ] **Emergency:** redeploy the previous build. The read path is fail-safe whether the
      CRM tables are **absent** or **present-but-empty**, so a revert is safe either way.
- [ ] **Never** run a destructive command against the production database to "undo".

Recovery limits, stated plainly: there is no versioned migration framework and no
down-migration tooling (`PHASE1-PLAN.md:890-891`). The only real protection is that the
change is **additive only**; that is why this plan refuses to alter `cars`/`leads`.

---

## 6. Suggested order of work (so that risk never increases before a proof)

1. Review pieces 1–5 (no publication effect at all) and merge them behind the bucket
   not existing → **no behaviour change**, because nothing can upload.
2. Owner completes §4 (bucket exists, verified private).
3. Piece 6 (the publish copy) is reviewed **separately** and merged last, because it is
   the only piece that can make a photo public.
4. Re-run the PostgreSQL gate (`tools/crm-postgres-gate.mjs`) and the full test suite
   after each merge.

---

## 7. Exact decisions requiring owner approval

| # | Question | Options | Recommendation | Approval |
|---|---|---|---|---|
| **A** | Approve **OD-4 = P1** and create the private `offers` bucket (§4)? | Approve P1 / choose another option | **Approve P1** — the app side is already built to it | ☐ |
| **B** | When a photo is **archived**, are the **bytes** kept or deleted? | (1) Keep the object, archive the row only; (2) delete the object, keep the archived row | **(1) Keep** — matches archive-never-delete; costs storage | ☐ |
| **C** | On **withdrawal**, is the public copy removed? | (1) Leave it (the listing is only hidden); (2) remove the public copy | **(1) Leave it** — the public listing is retained by W-A; removal is a separate cleanup | ☐ |
| **D** | Signed-URL **TTL** | 60 / 120 / 300 seconds | **120 s** | ☐ |
| **E** | Does **publication fail** if a photo copy fails? | (1) Publish anyway, log the failure; (2) block publication | **(1) Publish anyway** — a photo must not block a listing | ☐ |
| **F** | Approve the **six code pieces** in §2 as a reviewed change (piece 6 separately)? | Approve / amend / defer | **Approve, piece 6 last** | ☐ |

Plus the outstanding plan decisions, with their practical consequences:

| OD | Question | Recommendation | Practical consequence of each choice |
|---|---|---|---|
| **OD-2** | Is the duplicate-model review **blocking** or **advisory**? | **Blocking only for publication**; advisory elsewhere | **✅ DECIDED (owner, 2026-10-21): Option A — blocking on publication only.** Records are created and managed normally; publication is blocked while duplicate review is unresolved. Already in code (`isPublicationBlocked()` / `publishModel()` 409). **Fully blocking:** stalls admin work on a flag that may be wrong, and identity is not provable (C25). **Fully advisory:** a flagged duplicate can reach the public site. |
| **OD-3** | Reuse `dedupe.ts` by adaptation, or a **parallel scorer**? | **Small parallel scorer** (`src/services/duplicate-review.ts`) | **Reuse:** `dedupe.ts` is typed against discovery shapes (`DiscoveredCandidate`/`DedupeExisting`, including `batteryCapacityKwh`), so CRM code couples to discovery and a change to either risks the other. **Parallel:** duplicates a little logic but keeps the subsystems independent. Consequence of delay: S4 cannot start. |
| **OD-7** | Money representation | **Whole RWF integers**; new routes reject non-integers | **Integers:** matches three existing formatters and the financing maths that multiply `price` directly. **Minor units:** needs a divisor in all three formatters and in financing. RWF has no subdivision in practice. Consequence of delay: S3 cannot define a price column and the publish gate cannot write `cars.price`. **Evidence already supports integers** (`site.js:56-58`, `main.js:147-149`, `site.js:117`). |
| **OD-8** | Is "one active offer per `(dealer, vehicle)`" the right grain? | **Yes** — enforced by a partial unique index | **Recommended:** a dealer cannot have two live offers on one car; history accumulates; withdrawal frees the slot. **Too narrow** if a dealer runs two simultaneous campaigns on one unit (would need a `campaign` column). **Too wide** (no constraint) permits ambiguous duplicate live offers. Consequence of delay: S2 cannot write the index. **Note:** the index has now been **executed on real PostgreSQL and passes** (`POSTGRES-GATE-RESULT.md`). |

---

## 8. Corrections proposed to existing documents (not applied)

Only after your approval, so nothing is edited under you:

- `docs/PHASE1-PLAN.md:1912` — the example credential `postgres:postgres` is a
  placeholder; the real run used a throwaway password. Propose changing the example to
  `postgres:<throwaway-disposable-only>` to remove any implication that a real
  credential was used or printed.
- `docs/PHASE1-PLAN.md:1916` — "If it cannot be run … compatibility is unproven"
  contradicts line 1901 ("gate is CLEARED"). Propose rewording to: *"The gate has been
  cleared (see `docs/POSTGRES-GATE-RESULT.md`); re-run it whenever the schema or the
  translation changes, and do not proceed if a re-run fails."*
- `docs/STORAGE-OFFERS-BUCKET.md` §6 — add the two pieces this plan identifies and the
  original list omits: the **private-reference parser** must not be confused with the
  public one (Piece 2), and the **publish copy writes into the `cars` JSON blob**
  (Piece 6, R3/R4).

---

## 9. Explicitly not done in producing this document

- No code changed. No bucket created. No schema registered. No production read or write.
- No commit, push or deploy.
- `data/db.sqlite` untouched. `.env` untouched.
