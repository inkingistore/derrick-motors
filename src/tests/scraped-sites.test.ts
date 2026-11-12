import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../index';
import { sql } from '../db/connection';
import { db } from '../db';
import { hostOf, scrapedSites } from '../db/scraped-sites';

/**
 * Sites that worked.
 *
 * The rules this file pins down:
 *  - a site is remembered once, by hostname, without a leading `www.`;
 *  - a scan that returns cars counts, even when nothing is imported;
 *  - history can be rebuilt from `source_url` on existing cars, marked as
 *    inferred, and never from an image URL.
 */
async function login() {
  const agent = request.agent(createApp());
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

function carFrom(url: string, name = 'BYD E2 2023') {
  return { name, price: 21000000, year: '2023', url, image: '' };
}

beforeEach(async () => {
  await sql.run('DELETE FROM scrape_history');
});

describe('hostOf', () => {
  it('strips www and lowercases the host', () => {
    expect(hostOf('https://www.CarsM.com/listings/1')).toBe('carsm.com');
    expect(hostOf('http://dealer.example.rw/cars/leaf')).toBe('dealer.example.rw');
  });

  it('returns null for anything that is not a URL', () => {
    expect(hostOf('not-a-url')).toBeNull();
    expect(hostOf('')).toBeNull();
    expect(hostOf(undefined as unknown as string)).toBeNull();
  });
});

describe('remembering the website cars came from', () => {
  it('keeps an anonymous caller out', async () => {
    const res = await request(createApp()).get('/api/scrape/sites');
    expect([401, 403]).toContain(res.status);
  });

  it('records one row per host, counting the cars it produced', async () => {
    const agent = await login();

    await scrapedSites.remember('https://www.carsm.com/listings', { found: 2, imported: 2 });

    const res = await agent.get('/api/scrape/sites').expect(200);
    expect(res.body.sites).toHaveLength(1);
    expect(res.body.sites[0]).toMatchObject({ host: 'carsm.com', carCount: 2, origin: 'scrape' });
  });

  it('adds to the count on a later import instead of duplicating the host', async () => {
    const agent = await login();

    await scrapedSites.remember('https://carsm.com/1', { found: 1, imported: 1 });
    const first = (await agent.get('/api/scrape/sites').expect(200)).body.sites[0];

    await scrapedSites.remember('https://carsm.com/2', { found: 1, imported: 1 });
    const sites = (await agent.get('/api/scrape/sites').expect(200)).body.sites;

    expect(sites).toHaveLength(1);
    expect(sites[0].carCount).toBe(2);
    expect(sites[0].firstSeenAt).toBe(first.firstSeenAt);
    expect(sites[0].lastSeenAt >= first.lastSeenAt).toBe(true);
  });

  it('keeps a separate row for a second website, most recent first', async () => {
    const agent = await login();

    await scrapedSites.remember('https://carsm.com/1', { found: 1, imported: 1 });
    // `lastSeenAt` has millisecond precision. Without a gap the two writes can
    // share a stamp, and `all()` then falls back to the host tie-break — which
    // made this assertion depend on whether the clock ticked between the calls.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await scrapedSites.remember('https://dealer.example.rw/1', { found: 1, imported: 1 });

    const hosts = (await agent.get('/api/scrape/sites').expect(200)).body.sites.map((s: { host: string }) => s.host);
    expect(hosts).toEqual(['dealer.example.rw', 'carsm.com']);
  });

  it('rejects items with unusable URLs and does not create drafts', async () => {
    const agent = await login();

    // Items with unusable URLs are filtered before reaching Discovery
    const res = await agent.post('/api/scrape/import').send({ items: [carFrom('not-a-url')] }).expect(201);
    // Discovery import will fail to fetch, so no drafts are created
    expect(res.body.drafts).toBe(0);

    const sites = (await agent.get('/api/scrape/sites').expect(200)).body.sites;
    expect(sites).toHaveLength(0);
  });

  it('rejects items with missing name and does not create drafts', async () => {
    const agent = await login();

    // Items with missing name are filtered before reaching Discovery
    const res = await agent
      .post('/api/scrape/import')
      .send({ items: [{ name: '', price: 1, url: 'https://carsm.com/1' }] })
      .expect(400);
    expect(res.body.error).toBeTruthy();

    const sites = (await agent.get('/api/scrape/sites').expect(200)).body.sites;
    expect(sites).toHaveLength(0);
  });

  it('counts a scan that found cars, even when none is imported', async () => {
    await scrapedSites.remember('https://carsm.com/listings', { found: 5 });

    const site = await scrapedSites.get('carsm.com');
    expect(site).toMatchObject({ host: 'carsm.com', found: 5, carCount: 0, scans: 1 });
  });
});

describe('rebuilding history from cars already in stock', () => {
  it('adds each host once, marked as inferred, and is safe to repeat', async () => {
    const agent = await login();
    await sql.run('DELETE FROM cars');

    // `source_url` is written only by the scraper import, so the fixture is
    // placed through the db layer rather than the car API, which has no field
    // for it.
    const cars = [
      { id: 1, name: 'Lexus LX', category: 'suv', price: 1, year: 2025, location: 'Kigali', source_url: 'https://cars.rw.cari.africa/cars/view/1' },
      { id: 2, name: 'Yaris', category: 'sedan', price: 1, year: 2008, location: 'Kigali', source_url: 'https://cars.rw.cari.africa/cars/view/2' },
      { id: 3, name: 'Unsourced', category: 'sedan', price: 1, year: 2020, location: 'Kigali' },
    ];
    for (const c of cars) await db.cars.insert(c);

    const first = await agent.post('/api/scrape/sites/backfill').expect(200);
    expect(first.body.added).toBe(1);
    expect(first.body.hosts).toEqual(['cars.rw.cari.africa']);
    expect(first.body.sites[0]).toMatchObject({
      host: 'cars.rw.cari.africa',
      carCount: 2,
      origin: 'backfill',
      scans: 0,
    });

    // Running it again must not double the count or add a second row.
    const second = await agent.post('/api/scrape/sites/backfill').expect(200);
    expect(second.body.added).toBe(0);
    expect(second.body.sites).toHaveLength(1);
    expect(second.body.sites[0].carCount).toBe(2);
  });

  it('never treats an image host as a scraped site', async () => {
    const agent = await login();
    await sql.run('DELETE FROM cars');

    await db.cars.insert({
      id: 1,
      name: 'Photo only',
      category: 'sedan',
      price: 1,
      year: 2020,
      location: 'Kigali',
      image: 'https://images.unsplash.com/photo-123?w=800',
    });

    const res = await agent.post('/api/scrape/sites/backfill').expect(200);
    expect(res.body.hosts).toEqual([]);
    expect(res.body.sites).toHaveLength(0);
  });

  it('keeps a site a real scrape already recorded', async () => {
    const agent = await login();
    await sql.run('DELETE FROM cars');

    await scrapedSites.remember('https://carsm.com/listing/1', { found: 3, imported: 3 });
    await db.cars.insert({
      id: 1,
      name: 'From carsm',
      category: 'sedan',
      price: 1,
      year: 2020,
      location: 'Kigali',
      source_url: 'https://carsm.com/listing/1',
    });

    await agent.post('/api/scrape/sites/backfill').expect(200);

    const sites = await scrapedSites.all();
    expect(sites).toHaveLength(1);
    // Untouched: a scan count and its origin survive the rebuild.
    expect(sites[0]).toMatchObject({ host: 'carsm.com', scans: 1, carCount: 3, origin: 'scrape' });
  });
});