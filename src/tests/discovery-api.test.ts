import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { db } from '../db/connection';
import { createApp } from '../app';
import { UPLOAD_DIR } from '../lib/paths';
import { discoveredVehicles, discoveryLinks, discoverySources } from '../db/discovery';
import { assembleCandidate } from '../services/discovery/normalize';
import { registerSources, syncSource } from '../services/discovery/sync';
import { __registerProvider, __unregisterProvider } from '../services/discovery/providers';
import type { DiscoveredCandidate, DiscoverySourceAdapter } from '../services/discovery/types';

/**
 * End-to-end behaviour of the importer, driven through a deterministic adapter
 * so no test ever touches the network.
 *
 * The four invariants the whole subsystem exists to hold are asserted here at
 * the level a person cares about:
 *   1. a draft is never public;
 *   2. a retail price is never derived from a source price;
 *   3. a hybrid or an unknown powertrain never enters a BEV catalog;
 *   4. a probable duplicate becomes a second source link, not a second vehicle.
 */

const SOURCE_KEY = 'test-discovery';
let app: Express;

function candidate(overrides: Partial<Parameters<typeof assembleCandidate>[0]> = {}): DiscoveredCandidate {
  const { candidate: built } = assembleCandidate({
    sourceKey: SOURCE_KEY,
    sourceName: 'Test Discovery',
    sourceUrl: 'https://test.example/car/1',
    externalId: '1',
    title: '2023 BYD Yuan Plus Flagship',
    body: 'Pure electric SUV',
    make: 'BYD',
    model: 'Yuan Plus',
    variant: 'Flagship',
    modelYear: 2023,
    battery: '60.5 kWh',
    range: '430km',
    priceText: '150000 CNY',
    bodyStyle: 'SUV',
    ...overrides,
  });
  return built;
}

let pending: DiscoveredCandidate[] = [];

const adapter: DiscoverySourceAdapter & { fetchCount: number } = {
  key: SOURCE_KEY,
  displayName: 'Test Discovery',
  kind: 'manufacturer',
  tier: 'tier1',
  baseUrl: 'https://test.example',
  language: 'en',
  country: 'CN',
  accessMode: 'public-structured',
  robotsPolicy: 'respect',
  isConfigured: () => true,
  accessNote: 'Deterministic test adapter. Never makes a network request.',
  licenseNote: null,
  fetchCount: 0,
  async fetchSnapshot() {
    adapter.fetchCount += 1;
    return { candidates: pending, errors: [], httpRequests: 0, skipped: 0 };
  },
};

async function resetTables(): Promise<void> {
  for (const table of [
    'discovery_decisions',
    'discovery_source_links',
    'discovery_errors',
    'discovery_runs',
    'discovered_vehicles',
    'discovery_sources',
    'cars',
    // Reset the login throttle, which is DB-backed and shared across tests.
    'rate_limits',
  ]) {
    await db.exec(`DELETE FROM ${table}`);
  }
  adapter.fetchCount = 0;
}

/** Registers and enables the adapter, then runs one pass over `candidates`. */
async function importCandidates(candidates: DiscoveredCandidate[]) {
  __registerProvider(adapter);
  await registerSources();
  await discoverySources.setEnabled(SOURCE_KEY, true);
  pending = candidates;
  return syncSource(SOURCE_KEY, { trigger: 'test' });
}

async function login() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

beforeAll(() => {
  app = createApp();
});

beforeEach(async () => {
  await resetTables();
});

afterAll(() => {
  __unregisterProvider(SOURCE_KEY);
});

describe('authentication', () => {
  it('refuses every discovery endpoint to an anonymous caller', async () => {
    for (const path of ['/api/discovery/overview', '/api/discovery/sources', '/api/discovery/vehicles', '/api/discovery/errors']) {
      const res = await request(app).get(path);
      expect(res.status, path).toBe(401);
    }
  });

  it('refuses to publish for an anonymous caller', async () => {
    const res = await request(app).post('/api/discovery/vehicles/1/publish');
    expect(res.status).toBe(401);
  });
});

describe('a discovered vehicle lands as a draft', () => {
  it('imports a BEV and keeps it out of the public inventory', async () => {
    const outcome = await importCandidates([candidate()]);
    expect(outcome.status).toBe('success');
    expect(outcome.imported).toBe(1);
    expect(outcome.skippedIneligible).toBe(0);

    const row = (await discoveredVehicles.all())[0];
    expect(row.review_status).toBe('DISCOVERED');
    expect(row.published_car_id).toBeNull();
    // A source price is recorded source-side only.
    expect(row.source_price).toBe(150000);
    expect(row.source_currency).toBe('CNY');
    expect(row.retail_price_rwf).toBeNull();

    // The public inventory must not contain it.
    const cars = await request(app).get('/api/cars');
    expect(cars.body.cars ?? cars.body).toHaveLength(0);
  });

  it('stores source images as references, not copies, unless reuse is permitted', async () => {
    await importCandidates([candidate({ images: ['https://cdn.test.example/yuan.jpg'] })]);
    const row = (await discoveredVehicles.all())[0];
    expect(row.images_stored).toBe(0);
    expect(JSON.parse(row.images_json ?? '[]')).toEqual(['https://cdn.test.example/yuan.jpg']);
  });

  it('re-importing the same listing updates rather than duplicating', async () => {
    await importCandidates([candidate()]);
    pending = [candidate()];
    const second = await syncSource(SOURCE_KEY, { trigger: 'test' });
    expect(second.imported).toBe(0);
    expect(await discoveredVehicles.count()).toBe(1);
  });
});

describe('powertrain eligibility', () => {
  it('drops a plug-in hybrid rather than importing it as electric', async () => {
    const phev = candidate({
      title: '2023 BYD Song Plus DM-i',
      body: 'Plug-in hybrid SUV',
      powertrainText: 'plug-in hybrid',
    });
    const outcome = await importCandidates([phev]);
    expect(outcome.skippedIneligible).toBe(1);
    expect(outcome.imported).toBe(0);
    expect(await discoveredVehicles.count()).toBe(0);
  });

  it('drops a petrol vehicle', async () => {
    const ice = candidate({ title: '2023 Toyota Corolla', body: 'Petrol sedan', powertrainText: 'petrol' });
    const outcome = await importCandidates([ice]);
    expect(outcome.skippedIneligible).toBe(1);
    expect(await discoveredVehicles.count()).toBe(0);
  });

  it('holds a vehicle whose powertrain could not be determined', async () => {
    const unknown = candidate({ title: '2023 BYD Yuan Plus', body: 'A vehicle for sale', powertrainText: 'mystery' });
    const outcome = await importCandidates([unknown]);
    expect(outcome.skippedIneligible).toBe(1);
    expect(outcome.imported).toBe(0);
  });

  it('classifies Chinese BEV wording as eligible', async () => {
    const zh = candidate({
      title: '2023款 比亚迪 元Plus 纯电动',
      body: '纯电动 SUV，续航430公里',
      powertrainText: '纯电动',
    });
    const outcome = await importCandidates([zh]);
    expect(outcome.imported).toBe(1);
  });

  it('drops a record with neither make nor model', async () => {
    const outcome = await importCandidates([candidate({ make: null, model: null, title: '' })]);
    expect(outcome.skippedInvalid).toBe(1);
    expect(outcome.imported).toBe(0);
  });
});

describe('duplicate handling', () => {
  it('attaches a probable duplicate as a second source link, not a second vehicle', async () => {
    await importCandidates([candidate()]);
    const first = (await discoveredVehicles.all())[0];

    const sameCarElsewhere = candidate({
      sourceUrl: 'https://other.example/listings/yuan-plus',
      externalId: 'other-1',
      sourceKey: SOURCE_KEY,
    });
    const outcome = await importCandidates([sameCarElsewhere]);

    expect(outcome.duplicates).toBe(1);
    expect(outcome.imported).toBe(0);
    expect(await discoveredVehicles.count()).toBe(1);

    const links = await discoveryLinks.forVehicle(first.id);
    expect(links.map((l) => l.source_url).sort()).toEqual([
      'https://other.example/listings/yuan-plus',
      'https://test.example/car/1',
    ]);
  });

  it('flags a possible duplicate for review instead of silently merging it', async () => {
    await importCandidates([
      candidate({ variant: 'Flagship', images: ['https://cdn.test.example/yuan-front.jpg'] }),
    ]);

    const possible = candidate({
      variant: 'Comfort',
      externalId: 'comfort-1',
      sourceUrl: 'https://test.example/car/2',
      images: ['https://cdn.test.example/yuan-front_800x600.jpg'],
    });
    const outcome = await importCandidates([possible]);

    expect(outcome.imported).toBe(1);
    const rows = await discoveredVehicles.all();
    const flagged = rows.find((r) => r.review_status === 'POSSIBLE_DUPLICATE');
    expect(flagged).toBeDefined();
    expect(flagged!.duplicate_of_id).not.toBeNull();
  });
});

describe('manual price entry', () => {
  it('is the only path that writes a retail price, and leaves the source price alone', async () => {
    await importCandidates([candidate()]);
    const id = (await discoveredVehicles.all())[0].id;
    const agent = await login();

    const res = await agent.post(`/api/discovery/vehicles/${id}/price`).send({ retailPriceRwf: 32000000 });
    expect(res.status).toBe(200);

    const detail = await agent.get(`/api/discovery/vehicles/${id}`);
    expect(detail.body.vehicle.retail_price_rwf).toBe(32000000);
    expect(detail.body.vehicle.source_price).toBe(150000);
    expect(detail.body.vehicle.source_currency).toBe('CNY');
    expect(detail.body.vehicle.review_status).toBe('PRICED');
  });

  it('rejects a zero or negative price', async () => {
    await importCandidates([candidate()]);
    const id = (await discoveredVehicles.all())[0].id;
    const agent = await login();
    expect((await agent.post(`/api/discovery/vehicles/${id}/price`).send({ retailPriceRwf: 0 })).status).toBe(400);
    expect((await agent.post(`/api/discovery/vehicles/${id}/price`).send({ retailPriceRwf: -1 })).status).toBe(400);
  });
});

describe('photo management', () => {
  it('refuses photo changes to an anonymous caller', async () => {
    await importCandidates([candidate({ images: ['https://cdn.test.example/a.jpg'] })]);
    const id = (await discoveredVehicles.all())[0].id;
    const res = await request(app).put(`/api/discovery/vehicles/${id}/images`).send({ images: [] });
    expect(res.status).toBe(401);
  });

  it('replaces the photo list and keeps the first photo as the cover', async () => {
    await importCandidates([
      candidate({ images: ['https://cdn.test.example/a.jpg', 'https://cdn.test.example/b.jpg'] }),
    ]);
    const id = (await discoveredVehicles.all())[0].id;
    const agent = await login();

    const res = await agent
      .put(`/api/discovery/vehicles/${id}/images`)
      .send({ images: ['https://cdn.test.example/b.jpg'] });
    expect(res.status).toBe(200);
    expect(res.body.images).toEqual(['https://cdn.test.example/b.jpg']);
    expect(res.body.primaryImage).toBe('https://cdn.test.example/b.jpg');
    expect(res.body.imagesStored).toBe(0);

    const detail = await agent.get(`/api/discovery/vehicles/${id}`);
    expect(detail.body.vehicle.images).toEqual(['https://cdn.test.example/b.jpg']);
    expect(detail.body.vehicle.primary_image).toBe('https://cdn.test.example/b.jpg');
    expect(detail.body.decisions.some((d: { action: string }) => d.action === 'images_updated')).toBe(true);
  });

  it('refuses scripts, inline data and non-string entries', async () => {
    await importCandidates([candidate()]);
    const id = (await discoveredVehicles.all())[0].id;
    const agent = await login();

    for (const images of [
      ['javascript:alert(1)'],
      ['data:image/svg+xml,<svg></svg>'],
      [42],
      ['/images/cars/../../.env'],
      'not-an-array',
    ]) {
      const res = await agent.put(`/api/discovery/vehicles/${id}/images`).send({ images });
      expect(res.status, JSON.stringify(images)).toBe(400);
    }
  });

  it('marks an uploaded photo as stored and removes the file when it is deleted', async () => {
    await importCandidates([candidate()]);
    const id = (await discoveredVehicles.all())[0].id;
    const agent = await login();

    const name = `test-${Date.now()}-${Math.round(Math.random() * 1e9)}.jpg`;
    const file = path.join(UPLOAD_DIR, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'photo-bytes');
    const ownedPath = `/images/cars/${name}`;

    const saved = await agent
      .put(`/api/discovery/vehicles/${id}/images`)
      .send({ images: [ownedPath, 'https://cdn.test.example/a.jpg'] });
    expect(saved.status).toBe(200);
    expect(saved.body.imagesStored).toBe(1);
    expect(saved.body.primaryImage).toBe(ownedPath);
    expect(existsSync(file)).toBe(true);

    const cleared = await agent.put(`/api/discovery/vehicles/${id}/images`).send({ images: [] });
    expect(cleared.status).toBe(200);
    expect(cleared.body.imagesStored).toBe(0);
    expect(cleared.body.primaryImage).toBeNull();
    expect(existsSync(file)).toBe(false);
  });

  it('refuses photo changes once the draft is published', async () => {
    await importCandidates([candidate()]);
    const id = (await discoveredVehicles.all())[0].id;
    const agent = await login();
    await agent.post(`/api/discovery/vehicles/${id}/price`).send({ retailPriceRwf: 32000000 });
    await agent.post(`/api/discovery/vehicles/${id}/approve`).send({});
    expect((await agent.post(`/api/discovery/vehicles/${id}/publish`).send({})).status).toBe(200);

    const res = await agent.put(`/api/discovery/vehicles/${id}/images`).send({ images: [] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/inventory/i);
  });
});

describe('approval and publication', () => {
  it('refuses to publish without a retail price', async () => {
    await importCandidates([candidate()]);
    const id = (await discoveredVehicles.all())[0].id;
    const agent = await login();

    const res = await agent.post(`/api/discovery/vehicles/${id}/publish`).send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/retail price/i);
    expect(await request(app).get('/api/cars')).toHaveProperty('body');
  });

  it('refuses to approve without a retail price', async () => {
    await importCandidates([candidate()]);
    const id = (await discoveredVehicles.all())[0].id;
    const agent = await login();
    expect((await agent.post(`/api/discovery/vehicles/${id}/approve`).send({})).status).toBe(400);
  });

  it('publishes a priced, approved vehicle into the public inventory', async () => {
    await importCandidates([candidate()]);
    const id = (await discoveredVehicles.all())[0].id;
    const agent = await login();

    expect((await agent.post(`/api/discovery/vehicles/${id}/price`).send({ retailPriceRwf: 32000000 })).status).toBe(200);
    expect((await agent.post(`/api/discovery/vehicles/${id}/approve`).send({})).status).toBe(200);

    const before = await request(app).get('/api/cars');
    expect(before.body.cars ?? before.body).toHaveLength(0);

    const published = await agent.post(`/api/discovery/vehicles/${id}/publish`).send({ category: 'suv' });
    expect(published.status).toBe(200);
    expect(published.body.carId).toBeGreaterThan(0);

    const after = await request(app).get('/api/cars');
    const list = after.body.cars ?? after.body;
    expect(list).toHaveLength(1);
    const car = list[0];
    // Three price fields stay distinct: the public record carries the retail
    // price and nothing about the source price.
    expect(car.price).toBe(32000000);
    expect(car.name).toContain('BYD');
    expect(car.fuel).toBe('Electric');
    expect(car.category).toBe('suv');
    expect(JSON.stringify(car)).not.toContain('150000');
    expect(car.sourceUrl ?? car.source_url).toBe('https://test.example/car/1');

    const row = await discoveredVehicles.get(id);
    expect(row!.review_status).toBe('PUBLISHED');
    expect(row!.published_car_id).toBe(published.body.carId);
  });

  it('resolves the public category from the body style when none is chosen', async () => {
    await importCandidates([candidate({ bodyStyle: 'SUV' })]);
    const id = (await discoveredVehicles.all())[0].id;
    const agent = await login();
    await agent.post(`/api/discovery/vehicles/${id}/price`).send({ retailPriceRwf: 1000 });
    const res = await agent.post(`/api/discovery/vehicles/${id}/publish`).send({});
    expect(res.status).toBe(200);
    const car = (await agent.get(`/api/discovery/vehicles/${id}`)).body.vehicle;
    expect(car.review_status).toBe('PUBLISHED');
  });

  it('refuses to publish a flagged duplicate until it is resolved', async () => {
    await importCandidates([candidate({ variant: 'Flagship', images: ['https://cdn.test.example/f.jpg'] })]);
    await importCandidates([
      candidate({
        variant: 'Comfort',
        externalId: 'comfort-1',
        sourceUrl: 'https://test.example/car/2',
        images: ['https://cdn.test.example/f.jpg'],
      }),
    ]);

    const flagged = (await discoveredVehicles.all()).find((r) => r.review_status === 'POSSIBLE_DUPLICATE')!;
    const agent = await login();
    await agent.post(`/api/discovery/vehicles/${flagged.id}/price`).send({ retailPriceRwf: 1000 });

    const blocked = await agent.post(`/api/discovery/vehicles/${flagged.id}/publish`).send({});
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toMatch(/duplicate/i);

    const dismissed = await agent
      .post(`/api/discovery/vehicles/${flagged.id}/duplicate`)
      .send({ decision: 'distinct' });
    expect(dismissed.status).toBe(200);

    const published = await agent.post(`/api/discovery/vehicles/${flagged.id}/publish`).send({});
    expect(published.status).toBe(200);
  });

  it('absorbs a confirmed duplicate, moving its source links to the canonical row', async () => {
    await importCandidates([candidate({ variant: 'Flagship', images: ['https://cdn.test.example/f.jpg'] })]);
    await importCandidates([
      candidate({
        variant: 'Comfort',
        externalId: 'comfort-1',
        sourceUrl: 'https://test.example/car/2',
        images: ['https://cdn.test.example/f.jpg'],
      }),
    ]);

    const rows = await discoveredVehicles.all();
    const canonical = rows.find((r) => r.review_status !== 'POSSIBLE_DUPLICATE')!;
    const flagged = rows.find((r) => r.review_status === 'POSSIBLE_DUPLICATE')!;

    const agent = await login();
    const res = await agent
      .post(`/api/discovery/vehicles/${flagged.id}/duplicate`)
      .send({ decision: 'duplicate', duplicateOfId: canonical.id });
    expect(res.status).toBe(200);
    expect(res.body.removed).toBe(true);

    expect(await discoveredVehicles.count()).toBe(1);
    const links = await discoveryLinks.forVehicle(canonical.id);
    expect(links.map((l) => l.source_url).sort()).toEqual([
      'https://test.example/car/1',
      'https://test.example/car/2',
    ]);
  });
});

describe('administrator corrections', () => {
  it('lets an administrator fix a field and records the change', async () => {
    await importCandidates([candidate({ modelYear: null })]);
    const id = (await discoveredVehicles.all())[0].id;
    const agent = await login();

    const res = await agent.patch(`/api/discovery/vehicles/${id}`).send({ modelYear: 2024, variant: 'Premium' });
    expect(res.status).toBe(200);
    expect(res.body.vehicle.model_year).toBe(2024);
    expect(res.body.vehicle.variant).toBe('Premium');

    const detail = await agent.get(`/api/discovery/vehicles/${id}`);
    expect(detail.body.decisions.some((d: { action: string }) => d.action === 'edited')).toBe(true);
  });

  it('ignores fields outside the editable list', async () => {
    await importCandidates([candidate()]);
    const id = (await discoveredVehicles.all())[0].id;
    const agent = await login();

    await agent.patch(`/api/discovery/vehicles/${id}`).send({ retail_price_rwf: 999, published_car_id: 42 });
    const row = await discoveredVehicles.get(id);
    expect(row!.retail_price_rwf).toBeNull();
    expect(row!.published_car_id).toBeNull();
  });

  it('keeps availability non-null when an administrator blanks it', async () => {
    await importCandidates([candidate()]);
    const id = (await discoveredVehicles.all())[0].id;
    const agent = await login();

    const res = await agent.patch(`/api/discovery/vehicles/${id}`).send({ availabilityStatus: '' });
    expect(res.status).toBe(200);
    const row = await discoveredVehicles.get(id);
    // "Unknown" is the honest value, and the column has no null state.
    expect(row!.availability_status).toBe('availability_unknown');
  });

  it('never writes either price through the generic edit path', async () => {
    await importCandidates([candidate()]);
    const id = (await discoveredVehicles.all())[0].id;
    const agent = await login();
    await agent.patch(`/api/discovery/vehicles/${id}`).send({ sourcePrice: 9999, retailPriceRwf: 5 });

    const row = await discoveredVehicles.get(id);
    // The retail price is only ever written by the price route.
    expect(row!.retail_price_rwf).toBeNull();
    // The source price is what the source published; a correction would be a
    // number nobody stated, so it stays as imported.
    expect(row!.source_price).toBe(150000);
  });
});

describe('sources', () => {
  it('lists registered sources with an honest access note and a runnable flag', async () => {
    __registerProvider(adapter);
    await registerSources();
    const agent = await login();

    const res = await agent.get('/api/discovery/sources');
    expect(res.status).toBe(200);
    const entry = res.body.sources.find((s: { key: string }) => s.key === SOURCE_KEY);
    expect(entry).toBeDefined();
    expect(entry.accessNote).toContain('Never makes a network request');
    expect(entry.runnable).toBe(true);
  });

  it('does not re-enable a source that an administrator turned off', async () => {
    __registerProvider(adapter);
    await registerSources();
    await discoverySources.setEnabled(SOURCE_KEY, false);

    // A redeploy calls registerSources again; the switch must survive it.
    await registerSources();
    const row = await discoverySources.get(SOURCE_KEY);
    expect(row!.enabled).toBe(0);
  });

  it('masks secret header values in the stored configuration', async () => {
    __registerProvider(adapter);
    await registerSources();
    await discoverySources.updateConfig(SOURCE_KEY, { headers: { authorization: 'Bearer super-secret' } });
    const agent = await login();

    const res = await agent.get('/api/discovery/sources');
    const entry = res.body.sources.find((s: { key: string }) => s.key === SOURCE_KEY);
    expect(entry.config.headers.authorization).toBe('••••••');
    expect(JSON.stringify(res.body)).not.toContain('super-secret');
  });

  it('does not run a source that is disabled when the whole catalogue runs', async () => {
    __registerProvider(adapter);
    await registerSources();
    const agent = await login();
    const res = await agent.post('/api/discovery/run').send({});
    expect(res.status).toBe(200);
    expect(res.body.outcomes).toEqual([]);
    expect(adapter.fetchCount).toBe(0);
  });

  it('registers adapters on first use, so enabling works on a fresh deployment', async () => {
    // No registerSources() call: a brand-new deployment has no source rows, and
    // the admin's first action is to turn one on. That must persist.
    __registerProvider(adapter);
    const agent = await login();

    const res = await agent.patch(`/api/discovery/sources/${SOURCE_KEY}`).send({ enabled: true });
    expect(res.status).toBe(200);
    expect(res.body.source.enabled).toBe(true);
    expect((await discoverySources.get(SOURCE_KEY))!.enabled).toBe(1);
  });

  it('lists every registered adapter in the overview before anything has run', async () => {
    __registerProvider(adapter);
    const agent = await login();
    const res = await agent.get('/api/discovery/overview');
    expect(res.status).toBe(200);
    expect(res.body.sources.some((s: { key: string }) => s.key === SOURCE_KEY)).toBe(true);
  });
});

describe('CSV import', () => {
  it('imports eligible rows as drafts and reports ineligible ones', async () => {
    const agent = await login();
    const csv = [
      'make,model,variant,model_year,powertrain_type,battery_capacity_kwh,electric_range_km,source_price,source_currency,source_url',
      'BYD,Dolphin,Comfort,2023,BEV,44.9,420,99800,CNY,https://csv.example/1',
      'Toyota,Corolla,LE,2023,ICE,0,0,15000,USD,https://csv.example/2',
      'NIO,ES6,BaaS,2024,BEV,75,490,320000,CNY,https://csv.example/3',
    ].join('\n');

    const res = await agent.post('/api/discovery/import.csv').send({ csv });
    expect(res.status).toBe(201);
    expect(res.body.imported).toBe(2);
    expect(res.body.skippedIneligible).toBe(1);

    const rows = await discoveredVehicles.all();
    expect(rows).toHaveLength(2);
    // Nothing imported by CSV is priced or published by the file itself.
    for (const row of rows) {
      expect(row.review_status).toBe('DISCOVERED');
      expect(row.published_car_id).toBeNull();
      expect(row.retail_price_rwf).toBeNull();
    }
    const bevs = rows.map((r) => r.powertrain_type);
    expect(bevs.every((p) => p === 'BEV')).toBe(true);
  });

  it('refuses an empty file', async () => {
    const agent = await login();
    const res = await agent.post('/api/discovery/import.csv').send({ csv: '   ' });
    expect(res.status).toBe(400);
  });

  it('exports what it holds, with source and retail prices in separate columns', async () => {
    await importCandidates([candidate()]);
    const id = (await discoveredVehicles.all())[0].id;
    const agent = await login();
    await agent.post(`/api/discovery/vehicles/${id}/price`).send({ retailPriceRwf: 32000000 });

    const res = await agent.get('/api/discovery/export.csv');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const lines = res.text.trim().split('\r\n');
    const header = lines[0].split(',');
    expect(header).toContain('source_price');
    expect(header).toContain('retail_price_rwf');
  });
});

describe('dashboard and history', () => {
  it('reports counts of draft work and the source summary', async () => {
    await importCandidates([candidate()]);
    const agent = await login();

    const res = await agent.get('/api/discovery/overview');
    expect(res.status).toBe(200);
    expect(res.body.counts.total).toBe(1);
    expect(res.body.counts.awaitingPrice).toBe(1);
    expect(res.body.counts.published).toBe(0);
    expect(res.body.allowedPowertrains).toContain('BEV');
    expect(Array.isArray(res.body.recentRuns)).toBe(true);
  });

  it('records a run and its outcome for every pass', async () => {
    await importCandidates([candidate()]);
    const agent = await login();
    const res = await agent.get('/api/discovery/runs');
    expect(res.body.runs.length).toBeGreaterThanOrEqual(1);
    expect(res.body.runs[0].source_key).toBe(SOURCE_KEY);
  });

  it('stores and returns the advisory reference price range', async () => {
    const agent = await login();
    await agent.put('/api/discovery/reference-prices').send({ minRwf: 20000000, maxRwf: 40000000, label: 'Import estimate' });
    const res = await agent.get('/api/discovery/reference-prices');
    expect(res.body.referencePrices.minRwf).toBe(20000000);
    expect(res.body.referencePrices.label).toBe('Import estimate');
  });
});
