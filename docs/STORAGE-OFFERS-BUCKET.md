# Owner procedure — the private `offers` storage bucket (OD-4, P1)

**Status: NOT EXECUTED. This document is a procedure for the owner to follow in the
Supabase Console. Nothing in it has been done, and no code depends on it yet.**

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
The bucket is what *unlocks* storing a photo at all.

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

## 6. Code that must accompany the bucket (NOT written yet)

Creating the bucket alone stores nothing. The following is the complete remaining
work, all of which must be written, tested, and reviewed **after** the bucket exists
and **before** it is used in production:

1. **`UploadPurpose` gains an `'offer'` member** (`src/lib/storage.ts:18`), so the
   upload path can address the new bucket.
2. **A signed-URL function** in `src/lib/storage.ts` (e.g. `createSignedUrl(ref, ttl)`)
   using `@supabase/supabase-js`'s `createSignedUrl` — **no new dependency needed**,
   the client already exposes it.
3. **`upload()` learns the `offers` bucket**, replacing the current hardcoded
   `hero-`/`cars` choice (`src/lib/storage.ts:53`) with a purpose-driven mapping.
4. **A parse path for private refs.** `parseSupabaseRef` currently recognises only
   `/object/public/` URLs (`:34`), so it returns `null` for a private object. A private
   ref needs its **own** parser (`parsePrivateRef`), and `isOwnedImage()` (`:71-75`)
   must **not** be widened to accept one — that function gates deletion of public URLs.
   Note also that a private reference is stored **bucket-relative** (`offers/<name>`),
   not as a URL: a signed URL expires, so storing one would store something that rots.
5. **The publish-time copy** in the gate (`src/services/crm-publish.ts`): copy the
   chosen representative photo from `offers` into the public `cars` bucket when a
   model is published. This is the **only** place a private photo may become public,
   and it must be a deliberate, admin-triggered action. **The public destination is the
   `cars` row's JSON blob, not a column:** `cars` is `(id, data TEXT)`
   (`src/db/schema.ts:12`), the gallery lives at `cars.data.gallery` and the main photo
   at `cars.data.image` (`src/types.ts:61`, `src/routes/cars.ts:215-227`), and
   `buildCar()` currently sets neither (`src/services/crm-publish.ts:171-187`). So the
   copy means: download the private object → upload to `cars` → `db.cars.update()` the
   blob. If the copy fails, **publication still succeeds** and the failure is logged.

Until all five exist, offer photos **cannot be stored**, which is safe but not yet
useful. **Publication of a model, its price, and its availability caution do not
depend on any of this** — they work without photos.

**The detailed, reversible plan for all five (plus one archival piece) is in
`docs/PHOTO-STORAGE-IMPLEMENTATION-PLAN.md`.** That document also carries the console
checklist (§4), the backup/recovery checklist (§5), and the exact approvals required
(§7).

---

## 7. What this procedure must NOT do

- ❌ Do not create the bucket in any project other than the intended one.
- ❌ Do not make it public, and do not "temporarily" make it public to test.
- ❌ Do not add a policy granting `anon` or broad `authenticated` read access.
- ❌ Do not reuse, rename or modify the `cars` or `hero` buckets.
- ❌ Do not paste the service-role key, the database URL, or any connection string
  into a chat, an issue, or this document.
- ❌ Do not wire the bucket into the application before the code in §6 is reviewed.

---

## 8. Owner approvals required before activation

1. **Approve OD-4 = P1** (already the recommendation; this is the formal sign-off).
2. **Create the private `offers` bucket** by §3 and verify it by §4.
3. **Review the access policies** by §5 and confirm none grants public read.
4. **Approve the code in §6** as a separate, reviewed change.
5. **Record a backup/recovery point** for the project before any schema registration
   (§ the activation sequence in `docs/PHASE1-PLAN.md` §S1-12c).
