import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'http';
import { readFileSync } from 'fs';
import { join } from 'path';
import { scanCarUrl } from '../services/scraper';

const DIR = join(process.cwd(), '..', 'AppData', 'Local', 'Temp', 'opencode', 'fixtures');
const html = readFileSync(join(DIR, 'detail-with-related.html'), 'utf8');
const nestedHtml = readFileSync(join(DIR, 'detail-nested-mainentity.html'), 'utf8');

let server: Server;
let base = '';
let nestedBase = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(req.url && req.url.includes('olx') ? nestedHtml : html);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  base = `http://127.0.0.1:${port}/cars/toyota-yaris-automatic-2008`;
  nestedBase = `http://127.0.0.1:${port}/olx/item/toyota-fortuner-v-2017-iid-1119678637`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('single car detail URL', () => {
  it('returns only the car at this URL, with all of its photos', async () => {
    const result = await scanCarUrl(base);

    // Only the car whose detail page this is — not the related inventory.
    expect(result.count).toBe(1);

    const car = result.cars[0];
    expect(car.name).toBe('Toyota Yaris Automatic 2008');
    expect(car.price).toBe(11000000);
    expect((car.fuel || '').toLowerCase()).toContain('petrol');
    expect((car.transmission || '').toLowerCase()).toContain('automatic');
    expect(car.mileage).toBe('120000');
    expect(car.notes).toContain('Clean 2008 Yaris');

    const hero = car.image || '';
    const all = [hero, ...(car.gallery || [])];
    for (const n of [1, 2, 3, 4, 6, 7, 8]) {
      expect(all).toContain(`https://cdn.test/yaris-${n}.jpg`);
    }
    expect(all).toContain('https://cdn.test/yaris-5-hd.jpg');
    expect(all).toContain('https://cdn.test/yaris-6-hd.jpg');

    // No photos belonging to the other cars on the page.
    expect(all.some((u) => /hilux|prius|yaris2015/.test(u))).toBe(false);
    expect(all.some((u) => /logo\.png/.test(u))).toBe(false);

    expect(car.gallery || []).not.toContain(hero);
    expect(new Set(all).size).toBe(all.length);
  });

  it('understands a car nested in JSON-LD mainEntity with a nonce script tag', async () => {
    const result = await scanCarUrl(nestedBase);

    expect(result.count).toBe(1);
    // Falls back to the host (the fixture is served from an IP, no og:site_name).
    expect(result.siteName).toBe('127.0.0.1');

    const car = result.cars[0];
    expect(car.name).toBe('Toyota Fortuner V 2017');
    expect(car.price).toBe(10000000);
    expect((car.fuel || '').toLowerCase()).toContain('petrol');
    expect(car.source).toBe('json-ld');

    const all = [car.image || '', ...(car.gallery || [])];
    for (const n of ['648209789', '648206963', '648206965', '648207910', '648207911', '648207912']) {
      expect(all.some((u) => u.includes(n))).toBe(true);
    }
    // Illustration widget and the "similar ads" thumbnail are not car photos.
    expect(all.some((u) => /carInspectionWidget/.test(u))).toBe(false);
    expect(all.some((u) => /641886169/.test(u))).toBe(false);
  });
});
