import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { PUBLIC_DIR, UPLOAD_DIR, HERO_UPLOAD_DIR } from './paths';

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

export type UploadPurpose = 'car' | 'hero';

interface RemoteStore {
  upload(name: string, buffer: Buffer, contentType: string): Promise<string>;
  remove(ref: string): Promise<void>;
}

let cachedRemote: RemoteStore | null = null;

export function storageConfigured(): boolean {
  return Boolean(
    (process.env.SUPABASE_URL || '').trim() &&
      (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  );
}

const OBJECT_RE = /\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/;

/** Splits a Supabase object public URL into bucket + name, or null. */
export function parseSupabaseRef(ref: string): { bucket: string; name: string } | null {
  const m = ref.match(OBJECT_RE);
  if (!m) return null;
  return { bucket: decodeURIComponent(m[1]), name: decodeURIComponent(m[2]) };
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
      const bucket = name.startsWith('hero-') ? 'hero' : 'cars';
      const { error } = await client.storage
        .from(bucket)
        .upload(name, buffer, { contentType, upsert: false });
      if (error) throw new Error(`Supabase upload failed: ${error.message}`);
      return `${url.replace(/\/$/, '')}/storage/v1/object/public/${bucket}/${name}`;
    },
    async remove(ref) {
      const parsed = parseSupabaseRef(ref);
      if (!parsed) return;
      const { error } = await client.storage.from(parsed.bucket).remove([parsed.name]);
      if (error) throw new Error(`Supabase remove failed: ${error.message}`);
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
 */
export async function storeUpload(
  file: { originalname: string; buffer: Buffer; mimetype: string },
  purpose: UploadPurpose
): Promise<string> {
  const ext = path.extname(file.originalname).toLowerCase();
  const name = `${purpose}-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext || '.jpg'}`;

  if (storageConfigured()) {
    // Durable storage is the source of truth in production. If it fails we must
    // NOT quietly fall back to the ephemeral serverless /tmp: that would hand
    // back a URL that 404s on the next cold start. Surfacing the error lets the
    // admin see (and fix) a missing bucket or bad credential immediately.
    return remote().upload(name, file.buffer, file.mimetype || 'image/jpeg');
  }

  const dir = purpose === 'hero' ? HERO_UPLOAD_DIR : UPLOAD_DIR;
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), file.buffer);
    return `/images/${purpose === 'hero' ? 'hero' : 'cars'}/${name}`;
  } catch (err) {
    console.error('[storage] local write failed:', (err as Error).message);
    // Fallback to /tmp
    const tmpDir = '/tmp/derrick-motors';
    try {
      if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
      const subdir = purpose === 'hero' ? path.join(tmpDir, 'uploads-hero') : path.join(tmpDir, 'uploads-cars');
      if (!fs.existsSync(subdir)) fs.mkdirSync(subdir, { recursive: true });
      fs.writeFileSync(path.join(subdir, name), file.buffer);
      return `/images/${purpose === 'hero' ? 'hero' : 'cars'}/${name}`;
    } catch (e2) {
      throw new Error(`Failed to store image: ${(e2 as Error).message}`);
    }
  }
}

/** Deletes one image wherever it lives; never throws on a missing file. */
export async function removeStoredImage(ref: string): Promise<void> {
  if (!isOwnedImage(ref)) return;
  if (ref.startsWith('/images/cars/') || ref.startsWith('/images/hero/')) {
    await fs.promises.unlink(path.join(PUBLIC_DIR, ref)).catch(() => {});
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