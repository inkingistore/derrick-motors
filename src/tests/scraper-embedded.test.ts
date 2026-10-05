import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'http';
import { readFileSync } from 'fs';
import { join } from 'path';
import { scanCarUrl } from '../services/scraper';

const DIR = join(process.cwd(), '..', 'AppData', 'Local', 'Temp', 'opencode', 'fixtures');
const nextData = readFileSync(join(DIR, 'next-data.html'), 'utf8');
const page1 = readFileSync(join(DIR, 'page1.html'), 'utf8');
const page2 = readFileSync(join(DIR, 'page2.html'), 'utf8');

function listen(handler: (url: string) => string): Promise<{ server: Server; base: string }> {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(handler(req.url || ''));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, base: `http://127.0.0.1:${port}/cars` });
    });
  });
}

describe('JS-rendered listing (embedded JSON)', () => {
  let server: Server;
  let base = '';

  beforeAll(async () => {
    ({ server, base } = await listen(() => nextData));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('extracts cars shipped in __NEXT_DATA__ when there is no listing markup', async () => {
    const result = await scanCarUrl(base);
    const names = result.cars.map((c) => c.name);
    expect(names).toContain('Toyota RAV4 2019');
    expect(names).toContain('Nissan X-Trail 2020');
    expect(names.some((n) => /^home$/i.test(n))).toBe(false);

    const rav4 = result.cars.find((c) => c.name === 'Toyota RAV4 2019')!;
    expect(rav4.price).toBe(18500000);
    expect(rav4.currency).toBe('RWF');
    expect(rav4.image).toContain('rav4-1.jpg');
    expect((rav4.gallery || []).length).toBeGreaterThanOrEqual(2);
    expect(result.count).toBeGreaterThanOrEqual(2);
  });
});

describe('listing pagination', () => {
  let server: Server;
  let base = '';

  beforeAll(async () => {
    ({ server, base } = await listen((url) => (url.includes('page=2') ? page2 : page1)));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('follows the next-page link and gathers cars from page 2', async () => {
    const result = await scanCarUrl(base);
    const names = result.cars.map((c) => c.name);
    expect(names.some((n) => /Yaris/.test(n))).toBe(true);
    expect(names.some((n) => /Fit/.test(n))).toBe(true);
    expect(result.count).toBeGreaterThanOrEqual(2);
  });
});
