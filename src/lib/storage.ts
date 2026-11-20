import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { PUBLIC_DIR, UPLOAD_DIR, HERO_UPLOAD_DIR, OFFER_UPLOAD_DIR } from './paths';

/**
 * Image storage that works identically on every runtime:
 *
 * - Supabase Storage when `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` are set
 *   (production on Vercel — durable, CDN-backed, shared across instances).
 * - local disk otherwise (local development, unchanged behaviour).
 *
 * The rest of the app never needs to know which one is active: everything is
 * addressed by a string — `/images/cars/x.jpg` or a full Supabase URL — and
 * deletion is courtesy of `removeStoredImages()`.
 */

export type UploadPurpose = 'car' | 'hero' | 'offer';

/**
 * The **private** bucket dealer offer photos live in (OD-4 / P1).
 *
 * Named once here so no other module needs a string literal, and so a private
 * bucket cannot be confused with the two public ones. `cars` and `hero` are
 * public by design (the website loads photos straight from their CDN URLs);
 * `offers` is private and is only ever read through a short-lived signed URL.
 *
 * The bucket itself is created by the owner in the Supabase Console — see
 * `docs/STORAGE-OFFERS-BUCKET.md`. Nothing in this module creates a bucket.
 */
export const OFFERS_BUCKET = 'offers';

/** Which bucket an upload purpose writes to. Public: `car`, `hero`. Private: `offer`. */
export function bucketFor(purpose: UploadPurpose): string {
  switch (purpose) {
    case 'hero':
      return 'hero';
    case 'offer':
      return OFFERS_BUCKET;
    case 'car':
    default:
      return 'cars';
  }
}

/** True for a purpose whose bucket is private (OD-4 / P1). */
export function isPrivatePurpose(purpose: UploadPurpose): boolean {
  return purpose === 'offer';
}

interface RemoteStore {
  upload(name: string, buffer: Buffer, contentType: string): Promise<string>;
  remove(ref: string): Promise<void>;
  sign(name: string, ttlSeconds: number): Promise<string | null>;
  download(name: string): Promise<{ data: Buffer; contentType: string } | null>;
}

let cachedRemote: RemoteStore | null = null;

export function storageConfigured(): boolean {
  return Boolean(
    (process.env.SUPABASE_URL || '').trim() &&
      (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  );
}

/**
 * True when this process claims to be a production deployment.
 *
 * Read from the environment on every call (rather than the config object, which
 * is captured at import) so the guard below is honest on hosts that set
 * `NODE_ENV` late and testable without reloading modules.
 */
export function isProductionRuntime(): boolean {
  return (process.env.NODE_ENV || '').trim().toLowerCase() === 'production';
}

const OBJECT_RE = /\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/;

/**
 * Splits a Supabase object **public** URL into bucket + name, or null.
 *
 * Deliberately recognises only the public form. A private object is addressed by
 * a bucket-relative path and is parsed by `parsePrivateRef()` instead, so this
 * function can never silently start treating a private reference as something
 * the public site is allowed to fetch.
 */
export function parseSupabaseRef(ref: string): { bucket: string; name: string } | null {
  const m = ref.match(OBJECT_RE);
  if (!m) return null;
  return { bucket: decodeURIComponent(m[1]), name: decodeURIComponent(m[2]) };
}

/**
 * Splits a **private** offer-photo reference of the form `<bucket>/<name>` into
 * bucket + name, or null.
 *
 * Why a bucket-relative path rather than a URL: a URL minted for a private
 * object expires, so storing one would store something that rots. A path is
 * stable, and it is unambiguous about its own privacy — which is what lets
 * `isOwnedPrivateRef()` be a separate question from `isOwnedImage()`.
 *
 * Only the `offers` bucket is accepted. A reference naming any other bucket is
 * refused, so a private reference can never point at the public catalog.
 */
export function parsePrivateRef(ref: string): { bucket: string; name: string } | null {
  if (!ref || typeof ref !== 'string') return null;
  const trimmed = ref.trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return null;

  const slash = trimmed.indexOf('/');
  if (slash <= 0 || slash === trimmed.length - 1) return null;

  const bucket = trimmed.slice(0, slash);
  const name = trimmed.slice(slash + 1);
  if (bucket !== OFFERS_BUCKET) return null;
  // Reject `..` traversal and names that are really another bucket prefix.
  if (name.includes('..') || name.startsWith('/')) return null;

  return { bucket, name };
}

/**
 * True for a reference this deployment owns **privately**. Kept separate from
 * `isOwnedImage()` on purpose: `isOwnedImage()` gates deletion of public URLs,
 * and a private reference must never be treated as a public one.
 */
export function isOwnedPrivateRef(ref: string): boolean {
  return parsePrivateRef(ref) !== null;
}

function remote(): RemoteStore {
  if (cachedRemote) return cachedRemote;
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) throw new Error('Supabase Storage is not configured');
  const client: SupabaseClient = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  cachedRemote = {
    async upload(name, buffer, contentType) {
      // The bucket comes from the name's purpose prefix, kept from the previous
      // disk-based uploader so existing filenames and URLs are unchanged for
      // anything that already stored one. `offer-` is the only private prefix.
      const bucket = name.startsWith('hero-') ? 'hero' : name.startsWith('offer-') ? OFFERS_BUCKET : 'cars';
      const { error } = await client.storage
        .from(bucket)
        .upload(name, buffer, { contentType, upsert: false });
      if (error) throw new Error(`Supabase upload failed: ${error.message}`);
      // A private object is addressed by a bucket-relative path, never a public
      // URL — a public URL here would defeat the entire private-bucket design.
      if (bucket === OFFERS_BUCKET) return `${OFFERS_BUCKET}/${name}`;
      return `${url.replace(/\/$/, '')}/storage/v1/object/public/${bucket}/${name}`;
    },
    async remove(ref) {
      const parsed = parseSupabaseRef(ref) || parsePrivateRef(ref);
      if (!parsed) return;
      const { error } = await client.storage.from(parsed.bucket).remove([parsed.name]);
      if (error) throw new Error(`Supabase remove failed: ${error.message}`);
    },
    async sign(name, ttlSeconds) {
      const { data, error } = await client.storage.from(OFFERS_BUCKET).createSignedUrl(name, ttlSeconds);
      if (error) throw new Error(`Supabase signing failed: ${error.message}`);
      return data?.signedUrl ?? null;
    },
    async download(name) {
      const { data, error } = await client.storage.from(OFFERS_BUCKET).download(name);
      if (error) throw new Error(`Supabase download failed: ${error.message}`);
      if (!data) return null;
      const buffer = Buffer.from(await data.arrayBuffer());
      return { data: buffer, contentType: data.type || 'application/octet-stream' };
    },
  };
  return cachedRemote;
}

/** True for anything this deployment owns (local uploads or our Supabase bucket). */
export function isOwnedImage(ref: string): boolean {
  if (!ref || typeof ref !== 'string') return false;
  if (ref.startsWith('/images/cars/') || ref.startsWith('/images/hero/')) return true;
  return ref.startsWith('http') && parseSupabaseRef(ref) !== null;
}

/**
 * Persists an uploaded image and returns its address. The filename scheme is
 * kept from the previous disk-based uploader so URLs remain indistinguishable
 * from before for anything that already stored one.
 *
 * A **private** purpose (`offer`) returns a bucket-relative reference
 * (`offers/<name>`) and never a public path: not in Supabase, and not on local
 * disk either. That is what keeps C4 true in development as well as production —
 * a local offer photo is written under a private directory and served by no
 * route, rather than landing in `public/images/`.
 */
/**
 * Verifies that a buffer's leading bytes match a known image signature.
 * Extension checks alone are spoofable, so this is the real gate.
 */
export function isImageBuffer(buffer: Buffer): boolean {
  if (!buffer || buffer.length < 12) return false;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) return true;
  // WebP: RIFF....WEBP
  if (
    buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
    buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) return true;
  return false;
}

export async function storeUpload(
  file: { originalname: string; buffer: Buffer; mimetype: string },
  purpose: UploadPurpose
): Promise<string> {
  // A serverless production host has no durable local disk: anything written
  // there disappears on the next cold start, leaving stored `/images/...`
  // references that 404 forever. Refuse the upload instead of silently
  // succeeding into ephemeral storage. Local development is unaffected.
  if (!storageConfigured() && isProductionRuntime()) {
    throw new Error(
      'Persistent image storage is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. ' +
        'Uploads are refused in production because the local disk is ephemeral.'
    );
  }

  if (!isImageBuffer(file.buffer)) {
    throw new Error('Uploaded file is not a valid image (JPG, PNG, or WEBP)');
  }

  const ext = path.extname(file.originalname).toLowerCase();
  const name = `${purpose}-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext || '.jpg'}`;

  if (storageConfigured()) {
    // Durable storage is the source of truth in production. If it fails we must
    // NOT quietly fall back to the ephemeral serverless /tmp: that would hand
    // back a URL that 404s on the next cold start. Surfacing the error lets the
    // admin see (and fix) a missing bucket or bad credential immediately.
    return remote().upload(name, file.buffer, file.mimetype || 'image/jpeg');
  }

  if (isPrivatePurpose(purpose)) {
    // Local development: keep private bytes OUT of the served public tree.
    const dir = OFFER_UPLOAD_DIR;
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, name), file.buffer);
      return `${OFFERS_BUCKET}/${name}`;
    } catch (err) {
      throw new Error(`Failed to store private image: ${(err as Error).message}`);
    }
  }

  const dir = purpose === 'hero' ? HERO_UPLOAD_DIR : UPLOAD_DIR;
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), file.buffer);
    return `/images/${purpose === 'hero' ? 'hero' : 'cars'}/${name}`;
  } catch (err) {
    // No `/tmp` fallback: it would hand back a URL that 404s after the next
    // cold start. Surface the failure so the operator fixes the directory.
    throw new Error(`Failed to store image: ${(err as Error).message}`);
  }
}

/** The shortest signed-URL lifetime we will mint. */
export const SIGNED_URL_MIN_TTL_SECONDS = 60;
/** The longest signed-URL lifetime we will mint. */
export const SIGNED_URL_MAX_TTL_SECONDS = 300;
/** The default lifetime for an admin photo preview. */
export const SIGNED_URL_DEFAULT_TTL_SECONDS = 120;

/** True when `ttl` is a whole number of seconds inside the allowed window. */
export function isAllowedSignedTtl(ttlSeconds: number): boolean {
  return (
    Number.isInteger(ttlSeconds) &&
    ttlSeconds >= SIGNED_URL_MIN_TTL_SECONDS &&
    ttlSeconds <= SIGNED_URL_MAX_TTL_SECONDS
  );
}

/**
 * Mints a **short-lived** signed URL for a private offer photo, or `null`.
 *
 * Returns `null` — never a public URL — when any of these holds:
 *  - the reference is not a private `offers` reference;
 *  - storage is not configured (a local run should show "no preview", not a
 *    broken public link);
 *  - the requested TTL is outside the allowed window.
 *
 * The caller must already have authorised the request; this function only says
 * "here is a URL good for `ttl` seconds". It is the **only** way a private
 * photo's bytes become reachable at all.
 */
export async function createSignedUrl(
  ref: string,
  ttlSeconds: number = SIGNED_URL_DEFAULT_TTL_SECONDS
): Promise<string | null> {
  const parsed = parsePrivateRef(ref);
  if (!parsed) return null;
  if (!isAllowedSignedTtl(ttlSeconds)) return null;
  if (!storageConfigured()) return null;
  try {
    return await remote().sign(parsed.name, ttlSeconds);
  } catch (err) {
    console.error(`[storage] signing failed: ${(err as Error).message}`);
    return null;
  }
}

/**
 * Reads a private object's bytes (used by the deliberate publish-time copy).
 *
 * Returns `null` when the reference is not private or storage is unconfigured;
 * throws nothing on a missing object so a caller can degrade gracefully rather
 * than fail a publication over a photo.
 */
export async function downloadPrivateObject(
  ref: string
): Promise<{ data: Buffer; contentType: string } | null> {
  const parsed = parsePrivateRef(ref);
  if (!parsed || !storageConfigured()) return null;
  try {
    return await remote().download(parsed.name);
  } catch (err) {
    console.error(`[storage] private download failed: ${(err as Error).message}`);
    return null;
  }
}

/**
 * Deletes a private object. Kept separate from `removeStoredImage()` so a
 * private reference is never routed through the public-ownership check — the two
 * deletions address different stores and neither can be reached by the other.
 *
 * Handles both stores, exactly as `removeStoredImage()` does for public images:
 * the private Supabase `offers` bucket in production, and the private
 * local-development directory otherwise. Without the local branch a
 * development-time private object would be an unreachable orphan, since nothing
 * else knows how to delete it.
 *
 * Never throws on a missing object: deletion is best-effort, so a caller cannot
 * fail an archive because the bytes were already gone.
 */
export async function removePrivateObject(ref: string): Promise<void> {
  const parsed = parsePrivateRef(ref);
  if (!parsed) return;

  if (storageConfigured()) {
    try {
      await remote().remove(ref);
    } catch (err) {
      console.error(`[storage] private remove failed: ${(err as Error).message}`);
    }
    return;
  }

  // Local development: the bytes live in a private directory, never in `public/`.
  const onDisk = path.join(OFFER_UPLOAD_DIR, parsed.name);
  await fs.promises.unlink(onDisk).catch(() => {});
}

/**
 * The **only** way a private offer photo becomes public (OD-4 / P1, Piece 6).
 *
 * Reads the private object's bytes and writes them into public `cars` storage,
 * returning the resulting public URL — or `null` when the copy cannot be made.
 * `null` is never an error the caller must propagate: publication must survive a
 * missing photo, so the caller logs and continues.
 *
 * Two rules are enforced here rather than trusted to a caller:
 *
 *  - **Only a private `offers` reference is accepted.** A public reference (or a
 *    path, or an arbitrary URL) is never re-copied, so this cannot be turned into
 *    a general "make anything public" primitive.
 *  - **The public copy is a new object with a fresh name.** It is not a rename or
 *    an upsert of the private object, so the private original is left intact and
 *    the published URL is independent of it. That is what makes withdrawal
 *    (OD-14) able to keep the public listing while the private object's lifecycle
 *    stays under the admin's control.
 *
 * Both stores are handled, mirroring `removePrivateObject()`: the private
 * Supabase `offers` bucket in production, and the private local-development
 * directory otherwise. A local run therefore exercises the same code path as
 * production instead of silently returning `null`.
 */
export async function copyPrivateToPublic(ref: string): Promise<string | null> {
  const parsed = parsePrivateRef(ref);
  if (!parsed) return null;

  try {
    if (storageConfigured()) {
      const downloaded = await downloadPrivateObject(ref);
      if (!downloaded) return null;
      return await storeUpload(
        { originalname: parsed.name, buffer: downloaded.data, mimetype: downloaded.contentType },
        'car'
      );
    }

    // Local development: the bytes live outside `public/`; the copy is what
    // deliberately puts a public duplicate inside it.
    const source = path.join(OFFER_UPLOAD_DIR, parsed.name);
    const buffer = await fs.promises.readFile(source);
    return await storeUpload({ originalname: parsed.name, buffer, mimetype: 'image/jpeg' }, 'car');
  } catch (err) {
    console.error(`[storage] private→public copy failed: ${(err as Error).message}`);
    return null;
  }
}

/** Deletes one image wherever it lives; never throws on a missing file. */
export async function removeStoredImage(ref: string): Promise<void> {
  if (!isOwnedImage(ref)) return;
  if (ref.startsWith('/images/cars/') || ref.startsWith('/images/hero/')) {
    // Uploads may live in the configured UPLOAD_DIR (a mounted volume) rather
    // than under public/, so check both and remove whichever copy exists.
    const name = path.basename(ref);
    const dir = ref.startsWith('/images/cars/') ? UPLOAD_DIR : HERO_UPLOAD_DIR;
    await Promise.all([
      fs.promises.unlink(path.join(dir, name)).catch(() => {}),
      fs.promises.unlink(path.join(PUBLIC_DIR, ref)).catch(() => {}),
    ]);
    return;
  }
  if (storageConfigured()) {
    try {
      await remote().remove(ref);
    } catch (err) {
      console.error(`[storage] remove failed: ${(err as Error).message}`);
    }
  }
}

export function removeStoredImages(refs: string[]): Promise<void> {
  return Promise.all(refs.map((ref) => removeStoredImage(ref))).then(() => undefined);
}