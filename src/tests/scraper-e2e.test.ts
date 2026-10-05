import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'http';
import { readFileSync } from 'fs';
import { join } from 'path';
import { scanCarUrl } from '../services/scraper';

const DIR = join(process.cwd(), '..', 'AppData', 'Local', 'Temp', 'opencode', 'fixtures');
const listing = readFileSync(join(DIR, 'listing.html'), 'utf8');
const detail = readFileSync(join(DIR, 'detail.html'), 'utf8');

let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(req.url && req.url.includes('yaris-2008') ? detail : listing);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  base = `http://127.0.0.1:${port}/cars`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('scanCarUrl end-to-end', () => {
  it('collects the full photo set by following the detail page', async () => {
    const result = await scanCarUrl(base);
    expect(result.count).toBeGreaterThan(0);
    expect(result.siteName).toBe('Test Motors Rwanda');

    const car = result.cars.find((c) => c.name.includes('Yaris'));
    expect(car).toBeTruthy();
    expect(car!.price).toBe(11000000);

    const hero = car!.image || '';
    const all = [hero, ...(car!.gallery || [])];

    // JSON-LD photos from the detail page
    expect(all).toContain('https://cdn.test/yaris-1.jpg');
    expect(all).toContain('https://cdn.test/yaris-2.jpg');
    // lazy-loaded, srcset (largest rendition), background-image
    expect(all).toContain('https://cdn.test/yaris-4.jpg');
    expect(all).toContain('https://cdn.test/yaris-5-hd.jpg');
    expect(all).toContain('https://cdn.test/yaris-6-hd.jpg');
    expect(all).toContain('https://cdn.test/yaris-9.jpg');

    // junk filtered out
    expect(all.some((u) => /logo\.png/.test(u))).toBe(false);
    expect(all.some((u) => /_thumb\.jpg/.test(u))).toBe(false);
    expect(all.some((u) => /w=90/.test(u))).toBe(false);

    // hero excluded from its own gallery, no duplicates, capped
    expect(car!.gallery || []).not.toContain(hero);
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBeGreaterThanOrEqual(7);
    expect(all.length).toBeLessThanOrEqual(13);
  });
});
