import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../index';
import { isProductionRuntime, storeUpload } from '../lib/storage';
import { UPLOAD_DIR } from '../lib/paths';

/**
 * C8 — a production deployment must never write an upload to the ephemeral
 * local disk.
 *
 * On a serverless host `/tmp` is recycled between cold starts, so an upload
 * that "succeeds" there returns a stored `/images/...` reference that 404s
 * forever. When Supabase Storage is not configured, production uploads are
 * refused with an actionable error instead. Local development keeps writing to
 * disk exactly as before.
 */

const originalNodeEnv = process.env.NODE_ENV;

function setNodeEnv(value: string | undefined): void {
  if (value === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = value;
}

function uploadCount(): number {
  return existsSync(UPLOAD_DIR) ? readdirSync(UPLOAD_DIR).length : 0;
}

const written: string[] = [];

beforeEach(() => {
  // The vitest config already blanks these; repeat here so a stray `.env` or an
  // earlier test can never make this suite talk to a real bucket.
  process.env.SUPABASE_URL = '';
  process.env.SUPABASE_SERVICE_ROLE_KEY = '';
});

afterEach(() => {
  setNodeEnv(originalNodeEnv);
});

afterAll(() => {
  for (const file of written) {
    try {
      rmSync(file, { force: true });
    } catch {
      /* best effort */
    }
  }
});

describe('production uploads require persistent storage', () => {
  it('refuses a public upload when storage is unconfigured, writing nothing', async () => {
    setNodeEnv('production');
    const before = uploadCount();

    await expect(
      storeUpload({ originalname: 'car.jpg', buffer: Buffer.from('bytes'), mimetype: 'image/jpeg' }, 'car')
    ).rejects.toThrow(/Persistent image storage is not configured/);

    expect(uploadCount()).toBe(before);
  });

  it('refuses a private (offer) upload for the same reason', async () => {
    setNodeEnv('production');
    await expect(
      storeUpload({ originalname: 'offer.jpg', buffer: Buffer.from('bytes'), mimetype: 'image/jpeg' }, 'offer')
    ).rejects.toThrow(/Persistent image storage is not configured/);
  });

  it('surfaces the refusal through the admin upload endpoint as a clear 500', async () => {
    const agent = request.agent(createApp());
    await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);

    setNodeEnv('production');
    const res = await agent
      .post('/api/admin/upload')
      .field('purpose', 'car')
      .attach('image', Buffer.from('not-really-a-jpeg'), 'car.jpg');

    expect(res.status).toBe(500);
    expect(String(res.body.error)).toMatch(/Persistent image storage is not configured/);
  });

  it('preserves local development behaviour: the file is written to disk', async () => {
    setNodeEnv('development');
    const ref = await storeUpload(
      { originalname: 'car.jpg', buffer: Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAv/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABQAP//Z', 'base64'), mimetype: 'image/jpeg' },
      'car'
    );

    expect(ref.startsWith('/images/cars/')).toBe(true);
    const onDisk = path.join(UPLOAD_DIR, path.basename(ref));
    written.push(onDisk);
    expect(existsSync(onDisk)).toBe(true);
  });
});

describe('health reports whether uploads can be durable', () => {
  const app = createApp();

  it('says "missing" in production with no persistent storage', async () => {
    setNodeEnv('production');
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.storage).toBe('missing');
    expect(res.body.storagePersistent).toBe(false);
  });

  it('says "local" outside production, where disk is the intended store', async () => {
    setNodeEnv('development');
    const res = await request(app).get('/api/health');
    expect(res.body.storage).toBe('local');
    expect(res.body.storagePersistent).toBe(true);
  });
});

describe('isProductionRuntime', () => {
  it('recognises production case- and whitespace-insensitively', () => {
    setNodeEnv(' Production ');
    expect(isProductionRuntime()).toBe(true);
  });

  it('is false when NODE_ENV is unset', () => {
    setNodeEnv(undefined);
    expect(isProductionRuntime()).toBe(false);
  });
});
