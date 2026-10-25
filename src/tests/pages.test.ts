import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { db } from '../db';
import type { Express } from 'express';

let app: Express;

beforeAll(async () => {
  app = await createApp();
  // The test database starts empty; the vehicle page needs one real listing.
  await db.cars.insert({
    id: 13,
    name: 'BYD Atto 3',
    category: 'suv',
    price: 42000000,
    year: 2024,
    location: 'Kigali',
    fuel: 'Electric',
    battery: '60.5 kWh',
    range: '420 km',
  } as never);
});

describe('dedicated public pages (clean URLs)', () => {
  const pages: Array<[string, string]> = [
    ['/charging', 'chargingGrid'],
    ['/financing', 'CHOOSE HOW'],
    ['/contact', 'contactForm'],
    ['/amabwiriza', 'privacy'],
    ['/electric-cars-rwanda', 'evInventory'],
    ['/car/13', 'pdMainImg'],
  ];

  for (const [path, marker] of pages) {
    it(`GET ${path} serves the matching page`, async () => {
      const res = await request(app).get(path);
      expect(res.status).toBe(200);
      expect(res.text).toContain(marker);
      expect(String(res.headers['cache-control'])).toContain('no-cache');
    });
  }

  // Vercel redirects `/car.html` to `/car` (query preserved); this is the
  // second hop that turns the legacy vehicle link into its canonical URL.
  it('GET /car?id=13 redirects to /car/13', async () => {
    const res = await request(app).get('/car?id=13');
    expect(res.status).toBe(301);
    expect(res.headers.location).toBe('/car/13');
  });

  it('GET /car without an id redirects to the inventory', async () => {
    const res = await request(app).get('/car');
    expect(res.status).toBe(301);
    expect(res.headers.location).toBe('/#inventory');
  });

  it('the homepage links to the dedicated pages', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.text).toContain('/js/site.js');
    expect(res.text).toContain('data-site="header"');
  });
});
