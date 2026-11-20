import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { existsSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  OFFERS_BUCKET,
  bucketFor,
  isPrivatePurpose,
  parseSupabaseRef,
  parsePrivateRef,
  isOwnedPrivateRef,
  isOwnedImage,
  createSignedUrl,
  downloadPrivateObject,
  removePrivateObject,
  storeUpload,
  isAllowedSignedTtl,
  SIGNED_URL_DEFAULT_TTL_SECONDS,
  SIGNED_URL_MIN_TTL_SECONDS,
  SIGNED_URL_MAX_TTL_SECONDS,
  storageConfigured,
} from '../lib/storage';
import { OFFER_UPLOAD_DIR, UPLOAD_DIR, PUBLIC_DIR } from '../lib/paths';

/**
 * The private offer-photo primitives (OD-4 / P1, Workstream B).
 *
 * These tests exist to make the **privacy property** checkable rather than
 * asserted: a private reference is never parsed as a public one, no public URL
 * is ever produced for a private object, and a local private upload never lands
 * inside the served `public/` tree.
 */

const PUBLIC_URL = 'https://proj.supabase.co/storage/v1/object/public/cars/car-1.jpg';

describe('storage purpose → bucket mapping', () => {
  it('maps each purpose to its bucket, keeping the two public ones unchanged', () => {
    expect(bucketFor('car')).toBe('cars');
    expect(bucketFor('hero')).toBe('hero');
    expect(bucketFor('offer')).toBe(OFFERS_BUCKET);
  });

  it('knows which purposes are private', () => {
    expect(isPrivatePurpose('offer')).toBe(true);
    expect(isPrivatePurpose('car')).toBe(false);
    expect(isPrivatePurpose('hero')).toBe(false);
  });
});

describe('parseSupabaseRef (public) vs parsePrivateRef (private) never overlap', () => {
  it('parses only the public form', () => {
    expect(parseSupabaseRef(PUBLIC_URL)).toEqual({ bucket: 'cars', name: 'car-1.jpg' });
    expect(parseSupabaseRef(`${OFFERS_BUCKET}/x.jpg`)).toBeNull();
    expect(parseSupabaseRef('/images/cars/x.jpg')).toBeNull();
  });

  it('parses only the private offers form', () => {
    expect(parsePrivateRef(`${OFFERS_BUCKET}/offer-1.jpg`)).toEqual({
      bucket: OFFERS_BUCKET,
      name: 'offer-1.jpg',
    });
    expect(parsePrivateRef(PUBLIC_URL)).toBeNull();
    expect(parsePrivateRef('cars/x.jpg')).toBeNull();
    expect(parsePrivateRef(`${OFFERS_BUCKET}/`)).toBeNull();
    expect(parsePrivateRef('')).toBeNull();
  });

  it('refuses traversal and absolute names in a private reference', () => {
    expect(parsePrivateRef(`${OFFERS_BUCKET}/../../cars/x.jpg`)).toBeNull();
    expect(parsePrivateRef(`${OFFERS_BUCKET}//etc/passwd`)).toBeNull();
  });

  it('keeps the two ownership questions separate', () => {
    // A public URL is owned publicly, not privately.
    expect(isOwnedImage(PUBLIC_URL)).toBe(true);
    expect(isOwnedPrivateRef(PUBLIC_URL)).toBe(false);
    // A private ref is owned privately, and must NOT be treated as a public image
    // (that separation is what stops the public deletion path touching it).
    expect(isOwnedPrivateRef(`${OFFERS_BUCKET}/x.jpg`)).toBe(true);
    expect(isOwnedImage(`${OFFERS_BUCKET}/x.jpg`)).toBe(false);
  });
});

describe('signed-URL lifetime bounds', () => {
  it('accepts only whole seconds inside the allowed window', () => {
    expect(isAllowedSignedTtl(SIGNED_URL_MIN_TTL_SECONDS)).toBe(true);
    expect(isAllowedSignedTtl(SIGNED_URL_MAX_TTL_SECONDS)).toBe(true);
    expect(isAllowedSignedTtl(SIGNED_URL_DEFAULT_TTL_SECONDS)).toBe(true);
    expect(isAllowedSignedTtl(SIGNED_URL_MIN_TTL_SECONDS - 1)).toBe(false);
    expect(isAllowedSignedTtl(SIGNED_URL_MAX_TTL_SECONDS + 1)).toBe(false);
    expect(isAllowedSignedTtl(120.5)).toBe(false);
    expect(isAllowedSignedTtl(0)).toBe(false);
    expect(isAllowedSignedTtl(-120)).toBe(false);
  });
});

describe('createSignedUrl is fail-safe and never public', () => {
  beforeEach(() => {
    // Force the "storage not configured" path: no Supabase, so no signing.
    process.env.SUPABASE_URL = '';
    process.env.SUPABASE_SERVICE_ROLE_KEY = '';
  });

  it('returns null for a non-private reference', async () => {
    expect(await createSignedUrl(PUBLIC_URL)).toBeNull();
    expect(await createSignedUrl('/images/cars/x.jpg')).toBeNull();
    expect(await createSignedUrl('cars/x.jpg')).toBeNull();
  });

  it('returns null for a disallowed ttl even on a valid private ref', async () => {
    expect(await createSignedUrl(`${OFFERS_BUCKET}/x.jpg`, 9999)).toBeNull();
  });

  it('returns null (not a public URL) when storage is unconfigured', async () => {
    expect(storageConfigured()).toBe(false);
    const out = await createSignedUrl(`${OFFERS_BUCKET}/x.jpg`);
    expect(out).toBeNull();
  });

  it('downloadPrivateObject and removePrivateObject are no-ops without storage', async () => {
    expect(await downloadPrivateObject(`${OFFERS_BUCKET}/x.jpg`)).toBeNull();
    await expect(removePrivateObject(`${OFFERS_BUCKET}/x.jpg`)).resolves.toBeUndefined();
    await expect(removePrivateObject(PUBLIC_URL)).resolves.toBeUndefined();
  });
});

describe('a local private upload never lands in the served public tree', () => {
  const written: string[] = [];

  beforeEach(() => {
    process.env.SUPABASE_URL = '';
    process.env.SUPABASE_SERVICE_ROLE_KEY = '';
  });

  afterAll(() => {
    for (const f of written) {
      try {
        rmSync(f, { force: true });
      } catch {
        /* best effort */
      }
    }
  });

  it('stores an offer photo as a private ref under the private dir, not public/', async () => {
    const ref = await storeUpload(
      { originalname: 'shot.jpg', buffer: Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAv/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABQAP//Z', 'base64'), mimetype: 'image/jpeg' },
      'offer'
    );

    expect(ref.startsWith(`${OFFERS_BUCKET}/`)).toBe(true);
    expect(ref.includes('/object/public/')).toBe(false);
    expect(ref.startsWith('/images/')).toBe(false);

    const parsed = parsePrivateRef(ref)!;
    expect(parsed).not.toBeNull();
    const onDisk = path.join(OFFER_UPLOAD_DIR, parsed.name);
    written.push(onDisk);
    expect(existsSync(onDisk)).toBe(true);

    // The decisive check: it is NOT inside public/.
    const rel = path.relative(PUBLIC_DIR, onDisk);
    expect(rel.startsWith('..')).toBe(true);
    expect(statSync(onDisk).size).toBeGreaterThan(0);
  });

  it('still writes a car upload to the public tree (unchanged behaviour)', async () => {
    const ref = await storeUpload(
      { originalname: 'car.jpg', buffer: Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAv/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABQAP//Z', 'base64'), mimetype: 'image/jpeg' },
      'car'
    );
    expect(ref.startsWith('/images/cars/')).toBe(true);
    const onDisk = path.join(UPLOAD_DIR, ref.replace('/images/cars/', ''));
    written.push(onDisk);
    expect(existsSync(onDisk)).toBe(true);
  });
});
