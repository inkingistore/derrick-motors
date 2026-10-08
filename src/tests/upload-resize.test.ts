import { describe, it, expect, beforeAll } from 'vitest';
import { existsSync, readFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import sharp from 'sharp';
import { createApp } from '../index';
import { resizeToWidth } from '../lib/resize';

const UPLOAD_DIR = process.env.UPLOAD_DIR || join(process.cwd(), 'public', 'images', 'cars');

let bigJpeg: Buffer;
let smallJpeg: Buffer;

beforeAll(async () => {
  // Guard against a stray local Supabase configuration leaking into tests.
  process.env.SUPABASE_URL = '';
  process.env.SUPABASE_SERVICE_ROLE_KEY = '';

  bigJpeg = await sharp({
    create: { width: 3000, height: 2000, channels: 3, background: { r: 30, g: 80, b: 150 } },
  })
    .jpeg({ quality: 90 })
    .toBuffer();
  smallJpeg = await sharp({
    create: { width: 800, height: 600, channels: 3, background: { r: 120, g: 40, b: 20 } },
  })
    .jpeg()
    .toBuffer();
});

describe('resizeToWidth', () => {
  it('downscales a large image to the requested width, keeping format and ratio', async () => {
    const out = await resizeToWidth(bigJpeg, 1600);
    expect(out).not.toBeNull();
    const meta = await sharp(out!.buffer).metadata();
    expect(meta.width).toBe(1600);
    expect(meta.height).toBe(1067); // 3000x2000 aspect ratio preserved
    expect(meta.format).toBe('jpeg');
    expect(out!.ext).toBe('jpg');
    expect(out!.buffer.length).toBeLessThan(bigJpeg.length);
  });

  it('leaves an already-small image untouched (returns null)', async () => {
    expect(await resizeToWidth(smallJpeg, 1600)).toBeNull();
  });

  it('returns null for unreadable input instead of throwing', async () => {
    expect(await resizeToWidth(Buffer.from('this is not an image at all'), 1600)).toBeNull();
  });
});

describe('POST /api/admin/upload resize handling', () => {
  let agent: ReturnType<typeof request.agent>;

  beforeAll(async () => {
    const app = createApp();
    agent = request.agent(app);
    await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  });

  it('stores a gallery image downscaled to 1600px wide when resize=1600', async () => {
    const res = await agent
      .post('/api/admin/upload')
      .field('resize', '1600')
      .attach('image', bigJpeg, { filename: 'big.jpg', contentType: 'image/jpeg' })
      .expect(201);

    expect(res.body.path.startsWith('/images/cars/')).toBe(true);
    const storedPath = join(UPLOAD_DIR, res.body.path.replace('/images/cars/', ''));
    expect(existsSync(storedPath)).toBe(true);
    const meta = await sharp(readFileSync(storedPath)).metadata();
    expect(meta.width).toBe(1600);
    if (existsSync(storedPath)) unlinkSync(storedPath);
  });

  it('keeps the main photo at full quality when no resize is sent', async () => {
    const res = await agent
      .post('/api/admin/upload')
      .attach('image', bigJpeg, { filename: 'main.jpg', contentType: 'image/jpeg' })
      .expect(201);

    const storedPath = join(UPLOAD_DIR, res.body.path.replace('/images/cars/', ''));
    expect(existsSync(storedPath)).toBe(true);
    const meta = await sharp(readFileSync(storedPath)).metadata();
    expect(meta.width).toBe(3000);
    if (existsSync(storedPath)) unlinkSync(storedPath);
  });

  it('rejects a nonsensical resize width (skips resizing, stores as-is)', async () => {
    const res = await agent
      .post('/api/admin/upload')
      .field('resize', 'not-a-number')
      .attach('image', smallJpeg, { filename: 'small.jpg', contentType: 'image/jpeg' })
      .expect(201);
    const storedPath = join(UPLOAD_DIR, res.body.path.replace('/images/cars/', ''));
    const meta = await sharp(readFileSync(storedPath)).metadata();
    expect(meta.width).toBe(800);
    if (existsSync(storedPath)) unlinkSync(storedPath);
  });
});