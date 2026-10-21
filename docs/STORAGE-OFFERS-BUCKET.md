# Owner procedure — the private `offers` storage bucket (OD-4, P1)

**Status: BUCKET NOT EXECUTED — this remains the owner's console procedure. The supporting
code is now written and unit-tested (Workstream B, T-B1–B7) but is NOT activated in
production: nothing is uploaded, signed or copied until the bucket exists and storage
credentials are configured.**

---

## 1. Why this bucket must be private, and why the existing ones cannot be used

The approved design (**OD-4 → P1**) is: dealer offer photos live in a **private**
bucket, an admin views them through **short-lived signed URLs**, and a chosen photo
is **deliberately copied** into the public `cars` bucket only at publication time.

The earlier draft proposed reusing the `cars` bucket. That is **withdrawn as
incorrect**, on verified evidence:

| Evidence | Location | What it shows |
|---|---|---|
| The README says the bucket is public and why | `README.md:203-207` | *"`cars` … **public**, since the website loads photos straight from the CDN URL"* |
| `upload()` returns a **public-object** URL | `src/lib/storage.ts:58` | `${url}/storage/v1/object/public/${bucket}/${name}` |
| The URL parser recognises **only** the public form | `src/lib/storage.ts:34` | `OBJECT_RE = /\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/` |
| The bucket is chosen by a hardcoded prefix | `src/lib/storage.ts:53` | `name.startsWith('hero-') ? 'hero' : 'cars'` |

**Why "admin-only display" is not privacy.** A photo in a public bucket is served to
**anyone who has its URL**, with no authentication, whether or not the UI ever links
it. Hiding it in the admin panel does not make the object private, and there is no way
to revoke access short of deleting the object. Dealer offer photos are commercially
sensitive (`src/db/crm-ddl.ts:5-9`), so the public bucket cannot hold them.

**What protects photos today.** `src/db/offer-photos.ts` stores an **opaque reference**
and never builds a URL, never uploads, never signs and never copies. So no photo can
be disclosed by the code that exists now — the privacy property holds by construction.
The bucket is what *unlocks* storing a photo at all. (The storage-level code from §6 now
exists and is tested, but with the bucket absent and no credentials it fails safe:
signing and copying return `null`, never a public URL.)

---

## 2. Prerequisites

- Access to the **Supabase project used by this deployment** (the owner's console
  login). No credentials need to be shared with anyone, and none should be pasted
  anywhere.
- The `SUPABASE_URL` project reference, so you are certain you are in the right
  project. **Check the project name before creating anything.**
- Confirmation that this is the intended project — creating a bucket is additive and
  harmless, but creating it in the *wrong* project is wasted work.

---

## 3. Procedure — create the private bucket

1. Open the Supabase Console → select the **correct project**.
2. Go to **Storage** in the left sidebar.
3. Choose **New bucket**.
4. Fill in:
   - **Name:** `offers` — exactly this, lowercase. Do **not** rename `cars` or `hero`
     (bucket names are hardcoded in `src/lib/storage.ts:53`).
   - **Public bucket:** **OFF**. This is the critical setting. Leave the toggle
     **disabled**. A public bucket would defeat the entire design.
   - **File size limit:** the upload path already caps images; match the existing
     buckets' limit for consistency (check what `cars` uses and copy it).
   - **Allowed MIME types:** restrict to images (`image/jpeg,image/png,image/webp`)
     if the console offers the field.
5. Create the bucket.
6. **Do not** add any public read policy. Leave it private until the code path
   (below) is written and reviewed.

> Do not delete or modify the `cars` or `hero` buckets. The public site reads from
> `cars`; changing it would break the catalog.

---

## 4. Verifying the bucket is actually private (do this, do not assume)

Creating it with the toggle off is step one; **verify** it:

1. **Console check.** Storage → `offers` → the bucket's settings must show it as
   **not public** (no "Public" badge; the toggle still disabled).
2. **Anonymous read check.** Upload any test image (e.g. `_privacy-check.jpg`) into
   `offers` via the console, copy its URL, then fetch that URL **in a private/incognito
   browser window where you are not signed in to Supabase**:
   - **Expected:** `400`/`403` (or an error object), i.e. **denied**.
   - **If it returns the image bytes: the bucket is public — stop and fix the setting.**
   A public bucket is the one outcome that makes this design unsafe.
3. **Signed-URL check (optional, once code exists).** A signed URL must return the
   image while anonymous access does not. This proves the two paths differ.
4. **Delete the test image** afterwards (Storage → `offers` → select → delete).

Keep the two results (denied anonymous, allowed signed) as the evidence that the
bucket satisfies C4.

---

## 5. Access policies to review before activation

Review these **before** any code writes to the bucket. The deployment uses the
**service-role key server-side** (`SUPABASE_SERVICE_ROLE_KEY`,
`src/lib/storage.ts:9-11, 29-31`), which **bypasses RLS**. Consequences to check:

| Question | Why it matters | What to confirm |
|---|---|---|
| Are there any **public read** policies on `offers`? | A public read policy re-exposes what the toggle hides | There must be **none** for anonymous/`public` |
| Are there **broad authenticated** policies? | Any signed-in Supabase user could read dealer photos | Restrict to service role, or to no one |
| Does anything grant the **`anon`** role access? | The `anon` key is what the browser holds | `anon` must have **no** select on `offers` |
| Is the **service-role key** still server-only? | It bypasses RLS entirely | Never exposed to the browser; confirm it appears only in server env |
| Are there **storage.objects** policies scoped by bucket? | Supabase stores policy on `storage.objects` | Any policy must be `bucket_id = 'offers'`-scoped and non-public |

**The safe default is: no policies at all on `offers`.** The server writes and signs
with the service role; nothing else needs access. If a policy is required, it must
never grant the `anon` role read access to this bucket.

**Least privilege note (recommended, requires its own approval).** The service-role
key can read *every* bucket. A tighter design would use a restricted role that can
only touch `offers`. That is a separate hardening step — do not do it as part of this
procedure.

---

## 6. Code that accompanies the bucket (all pieces written and unit-tested; not activated)

Creating the bucket alone stores nothing. The code below is now **implemented and covered by
tests** (Workstream B, T-B1–B7 in `docs/CRM-COMPLETION-TRACKER.md`); it is **not activated**
in production until the bucket exists, storage credentials are configured, and the owner
approves the change (§8).

1. **`UploadPurpose` gains an `'offer'` member** (`src/lib/storage.ts`), so the upload path
   can address the new bucket. Done — `bucketFor()` / `isPrivatePurpose()` / `OFFERS_BUCKET`.
2. **A signed-URL function** — `createSignedUrl(ref, ttl)` in `src/lib/storage.ts`, using
   `@supabase/supabase-js` (**no new dependency**). Done, with a TTL clamped to 60–300 s
   (default 120) and `null` — never a public URL — when unconfigured or misused.
3. **The upload path learns the `offers` bucket**, replacing the hardcoded `hero-`/`cars`
   choice with a purpose-driven mapping (`bucketFor`). Done: a private purpose returns a
   **bucket-relative** reference (`offers/<name>`), never a public path, in Supabase **and** on
   local disk (`OFFER_UPLOAD_DIR`, outside `public/`).
4. **A parse path for private refs.** `parseSupabaseRef` recognises only `/object/public/`
   URLs, so `parsePrivateRef()` was added for private refs — and `isOwnedImage()` was **not**
   widened, so the public deletion path cannot touch a private object (proven by test). A
   private reference is stored **bucket-relative** (`offers/<name>`), never as a signed URL,
   which would rot on expiry.
5. **The publish-time copy** in the gate (`src/services/crm-publish.ts`). Done:
   `copyRepresentativePhotos()` runs inside `publishModel()` after the listing is created,
   reads only `offerPhotos.representativeFor()` through the explicit model→unit→offer join,
   and writes `image`/`gallery` into the existing `cars.data` JSON blob via `cars.update()`
   (**not** a column; `buildCar()` sets neither). The new `copyPrivateToPublic()` accepts
   **only** private `offers` references and writes a **new** public object, leaving the
   private original intact. If the copy fails, **publication still succeeds** and the failure
   is logged as `offer_photo_publish_copy_failed`.
6. **Archive/delete (added after the five).** Archiving a photo keeps its bytes; a separate
   admin-only `DELETE /api/crm/offer-photos/:id/object` is the single deliberate destructive
   path, refuses a non-private reference, and logs `offer_photo_object_removed`.

All six are unit-tested without the bucket; **nothing can be uploaded, signed or copied in
production until the bucket exists and storage credentials are set** — with storage
unconfigured, signing and copying return `null` (fail-safe), so nothing leaks.

**Publication of a model, its price, and its availability caution do not depend on any of
this** — they work without photos, exactly as before.

**The detailed, reversible plan is in `docs/PHOTO-STORAGE-IMPLEMENTATION-PLAN.md`.** That
document also carries the console checklist (§4), the backup/recovery checklist (§5), and the
exact approvals required (§7).

### 6a. Manual verification once the bucket exists (do these in order)

Run after §3–§5, on the isolated/staging deployment first:

1. Configure `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` for the environment and confirm the
   `offers` bucket is reachable by the service role only.
2. Upload one offer photo through the admin path; expect a **bucket-relative** reference
   (`offers/<name>`), **not** a public URL, in `offer_photos.url`.
3. `GET /api/crm/dealer-offers/:id/photos/previews` → a signed URL (`previewUrl`). Fetch it:
   it must return the image. Then fetch the object's **public** path anonymously: it must be
   **denied**. This is the C4 evidence (denied anonymous, allowed signed).
4. Mark one photo representative, publish the model, and confirm the public `cars` row gains
   `image`/`gallery` pointing at a public `cars`-bucket URL while the private original remains.
5. Rename (or remove) the private object, re-publish a fresh model, and confirm the listing
   still publishes and logs `offer_photo_publish_copy_failed`.

---

## 7. What this procedure must NOT do

- ❌ Do not create the bucket in any project other than the intended one.
- ❌ Do not make it public, and do not "temporarily" make it public to test.
- ❌ Do not add a policy granting `anon` or broad `authenticated` read access.
- ❌ Do not reuse, rename or modify the `cars` or `hero` buckets.
- ❌ Do not paste the service-role key, the database URL, or any connection string
  into a chat, an issue, or this document.
- ❌ Do not enable photo uploads in production before §6 is approved, the bucket is
  verified private (§4), the policies are confirmed (§5), and the backup point is recorded (§8).

---

## 8. Owner approvals required before activation

1. **Approve OD-4 = P1** (already the recommendation; this is the formal sign-off).
2. **Create the private `offers` bucket** by §3 and verify it by §4.
3. **Review the access policies** by §5 and confirm none grants public read.
4. **Approve the code in §6** as a separate, reviewed change.
5. **Record a backup/recovery point** for the project before any schema registration
   (§ the activation sequence in `docs/PHASE1-PLAN.md` §S1-12c).
