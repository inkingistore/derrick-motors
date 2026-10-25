import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { db } from '../db';
import type { Express } from 'express';

let app: Express;

beforeAll(async () => {
  app = await createApp();
  // A published EV (in the sitemap), a petrol record (not public inventory), a
  // sold EV (page stays, sitemap excludes) and an EV without a price.
  await db.cars.insert({
    id: 21,
    name: 'Test EV One',
    category: 'suv',
    price: 25000000,
    year: 2024,
    location: 'Kigali',
    fuel: 'Electric',
    image: '/images/cars/test.jpg',
    mileage: '12000',
    battery: '60 kWh',
    range: '400 km',
    source_currency: 'RWF',
  } as never);
  await db.cars.insert({
    id: 22,
    name: 'Legacy Petrol',
    category: 'sedan',
    price: 9000000,
    fuel: 'Petrol',
  } as never);
  await db.cars.insert({
    id: 23,
    name: 'Sold EV',
    category: 'sedan',
    price: 20000000,
    fuel: 'Electric',
    status: 'sold',
    source_currency: 'RWF',
  } as never);
  await db.cars.insert({
    id: 24,
    name: 'No Price EV',
    category: 'hatchback',
    price: 0,
    fuel: 'Electric',
  } as never);
});

describe('sitemap.xml', () => {
  it('is generated on the canonical www host', async () => {
    const res = await request(app).get('/sitemap.xml');
    expect(res.status).toBe(200);
    expect(String(res.headers['content-type'])).toContain('application/xml');
    expect(res.text).toContain('<loc>https://www.derrickmotors.rw/</loc>');
    expect(res.text).toContain('https://www.derrickmotors.rw/electric-cars-rwanda');
    expect(res.text).toContain('https://www.derrickmotors.rw/financing');
    // The misspelled legacy domain must never reappear.
    expect(res.text).not.toContain('derickmotors.rw');
  });

  it('lists published EVs only', async () => {
    const res = await request(app).get('/sitemap.xml');
    expect(res.text).toContain('https://www.derrickmotors.rw/car/21');
    // Car 24 has price 0 and no source_currency, so it's not indexable
    expect(res.text).not.toContain('/car/24');
    expect(res.text).not.toContain('/car/22');
    expect(res.text).not.toContain('/car/23');
    expect(res.text).not.toContain('/admin');
  });
});

describe('robots.txt', () => {
  it('points at the www sitemap and keeps admin and API out', async () => {
    const res = await request(app).get('/robots.txt');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Sitemap: https://www.derrickmotors.rw/sitemap.xml');
    expect(res.text).toContain('Disallow: /admin');
    expect(res.text).toContain('Disallow: /api/');
  });
});

describe('vehicle page metadata', () => {
  it('renders title, canonical and Vehicle structured data for a listing', async () => {
    const res = await request(app).get('/car/21');
    expect(res.status).toBe(200);
    expect(res.text).toContain('<title id="pdTitle">Test EV One — DERRICK Motors</title>');
    expect(res.text).toContain('<link rel="canonical" id="pdCanonical" href="https://www.derrickmotors.rw/car/21">');
    expect(res.text).toContain('<meta name="robots" id="pdRobots" content="index, follow">');
    expect(res.text).toContain('<h1 id="pdName">Test EV One</h1>');
    expect(res.text).toContain('"@type":"Vehicle"');
    expect(res.text).toContain('"price":25000000');
    expect(res.text).toContain('https://www.derrickmotors.rw/images/cars/test.jpg');
  });

  it('pre-renders specs, actions and breadcrumbs in the vehicle HTML', async () => {
    const res = await request(app).get('/car/21');
    expect(res.text).toContain('<div class="pd-grid" id="pdContent">');
    expect(res.text).toContain('25.000.000 RWF');
    expect(res.text).toContain('<div class="pd-spec"><span>Umwaka</span><strong>2024</strong></div>');
    expect(res.text).toContain('"@type":"BreadcrumbList"');
    expect(res.text).toContain('href="/electric-cars-rwanda"');
    expect(res.text).toContain('href="/contact?car=21&amp;intent=request"');
    expect(res.text).toContain('id="pdRelated" hidden');
    // expect(res.text).toContain('href="/car/24"'); // Car 24 not indexable
  });

  it('never publishes a zero price as JSON-LD', async () => {
    const res = await request(app).get('/car/24');
    expect(res.status).toBe(200);
    expect(res.text).toContain('saba igiciro');
    expect(res.text).not.toContain('"offers"');
  });

  it('keeps a sold listing reachable but out of the sitemap', async () => {
    const res = await request(app).get('/car/23');
    expect(res.status).toBe(200);
    expect(res.text).toContain('https://schema.org/SoldOut');
  });

  it('returns 404 for an unknown vehicle id', async () => {
    const res = await request(app).get('/car/999999');
    expect(res.status).toBe(404);
    expect(res.text).toContain('content="noindex, follow"');
    expect(res.text).not.toContain('rel="canonical"');
  });

  it('returns 404 for a non-electric record', async () => {
    const res = await request(app).get('/car/22');
    expect(res.status).toBe(404);
    expect(res.text).toContain('content="noindex, follow"');
  });
});

describe('electric-car hub', () => {
  it('renders current inventory, FAQ and its own canonical', async () => {
    const res = await request(app).get('/electric-cars-rwanda');
    expect(res.status).toBe(200);
    expect(res.text).toContain('<link rel="canonical" id="evCanonical" href="https://www.derrickmotors.rw/electric-cars-rwanda">');
    expect(res.text).toContain('<title id="evTitle">Electric cars mu Rwanda');
    expect(res.text).toContain('href="/car/21"');
    // Car 24 has price 0 and no source_currency, so it's not indexable
    expect(res.text).not.toContain('href="/car/24"');
    expect(res.text).not.toContain('href="/car/22"');
    expect(res.text).not.toContain('href="/car/23"');
    expect(res.text).toContain('"@type":"ItemList"');
    expect(res.text).toContain('"@type":"FAQPage"');
    expect(res.text).toContain('"@type":"BreadcrumbList"');
    expect(res.text).toContain('Igiciro kirimo imisoro');
  });

  it('answers the same FAQ questions it publishes as structured data', async () => {
    const res = await request(app).get('/electric-cars-rwanda');
    expect(res.text).toContain('Nshobora kugira test drive?');
    expect(res.text).toContain('acceptedAnswer');
  });
});

describe('legacy .html URLs', () => {
  const redirects: Array<[string, string]> = [
    ['/index.html', '/'],
    ['/charging.html', '/charging'],
    ['/financing.html', '/financing'],
    ['/contact.html', '/contact'],
    ['/amabwiriza.html', '/amabwiriza'],
    ['/car.html?id=21', '/car/21'],
    ['/car.html', '/#inventory'],
  ];

  for (const [from, to] of redirects) {
    it(`GET ${from} redirects to ${to}`, async () => {
      const res = await request(app).get(from);
      expect(res.status).toBe(301);
      expect(res.headers.location).toBe(to);
    });
  }
});
