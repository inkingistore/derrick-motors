import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'http';
import { readFileSync } from 'fs';
import { join } from 'path';
import { scanCarUrl } from '../services/scraper';

const DIR = join(process.cwd(), '..', 'AppData', 'Local', 'Temp', 'opencode', 'fixtures');
const grid = readFileSync(join(join(DIR, 'listing-grid.html')), 'utf8');

let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(grid);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  base = `http://127.0.0.1:${port}/cars`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('listing page URL', () => {
  it('still returns every car on the page', async () => {
    const result = await scanCarUrl(base);
    const names = result.cars.map((c) => c.name);
    expect(names.some((n) => /Yaris/.test(n))).toBe(true);
    expect(names.some((n) => /Hilux/.test(n))).toBe(true);
    expect(names.some((n) => /Prius/.test(n))).toBe(true);
    expect(result.count).toBeGreaterThanOrEqual(3);
  });
});
