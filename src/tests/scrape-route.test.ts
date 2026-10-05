import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'http';
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { createApp } from '../index';

const DIR = join(process.cwd(), '..', 'AppData', 'Local', 'Temp', 'opencode', 'fixtures');
const detail = readFileSync(join(DIR, 'detail-with-related.html'), 'utf8');

let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(detail);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  base = `http://127.0.0.1:${port}/cars/toyota-yaris-automatic-2008`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('POST /api/scrape/scan with a single car URL', () => {
  it('returns one car with all of its photos', async () => {
    const app = createApp();
    const agent = request.agent(app);

    await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);

    const res = await agent
      .post('/api/scrape/scan')
      .send({ url: base })
      .expect(200);

    expect(res.body.count).toBe(1);
    const car = res.body.cars[0];
    expect(car.name).toBe('Toyota Yaris Automatic 2008');
    expect(car.price).toBe(11000000);

    const all = [car.image, ...(car.gallery || [])];
    expect(all.length).toBeGreaterThanOrEqual(7);
    expect(all.some((u: string) => /hilux|prius|yaris2015/.test(u))).toBe(false);
  });
});
