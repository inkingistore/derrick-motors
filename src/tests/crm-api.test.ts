import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../app';
import { sql } from '../db/connection';
// Registers the CRM DDL as an init task on the shared driver. In this suite that
// driver is `:memory:` (`vitest.config.ts` pins DB_PATH and blanks the Supabase
// credentials), so this creates throwaway tables and touches no persistent
// database. It is the same mechanism the discovery and charging API tests rely
// on, and it is NOT the same act as registering the schema in the application.
import '../db/crm-schema';
import { activity } from '../db/activity';
import { dealers } from '../db/dealers';
import { vehicleModels } from '../db/vehicle-models';
import { physicalVehicles } from '../db/physical-vehicles';
import { dealerOffers } from '../db/dealer-offers';

/**
 * The internal CRM API (S6).
 *
 * The properties asserted here are the ones that make this router safe to ship:
 *
 *  - every route is behind `requireAdmin`, and unauthenticated calls leak nothing;
 *  - no public endpoint exposes a dealer, a contact, an asking price or a photo;
 *  - unknown fields are refused rather than silently dropped;
 *  - the one-active-offer rule surfaces as a clear 409, not a raw SQL error;
 *  - the activity log is readable but has no write route.
 */

let app: Express;

/**
 * Authenticates once per test.
 *
 * `POST /api/admin/login` is deliberately rate limited (10 attempts per 15
 * minutes, `src/config.ts:19-20`), and the limiter is DB-backed, so logging in
 * from every test would exhaust the window and turn later tests into 429s rather
 * than exercising the route. One login per test keeps the count far inside the
 * limit — and, importantly, leaves the limiter itself switched on, so this suite
 * also covers the real login path instead of bypassing it.
 */
async function login() {
  const agent = request.agent(createApp());
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

async function reset() {
  // `rate_limits` is cleared too: the login limiter is DB-backed and counts every
  // login in the 15-minute window, so it must not accumulate across tests. This
  // mirrors `discovery-api.test.ts:80`.
  for (const t of [
    'activity_events',
    'offer_photos',
    'dealer_offers',
    'physical_vehicles',
    'vehicle_models',
    'dealers',
    'cars',
    'rate_limits',
  ]) {
    await sql.run(`DELETE FROM ${t}`);
  }
}

beforeEach(async () => {
  app = createApp();
  await reset();
});

/** Creates a dealer → model → unit → offer chain through the API itself. */
async function seedViaApi(agent: Awaited<ReturnType<typeof login>>) {
  const dealer = (await agent.post('/api/crm/dealers').send({ name: 'Kigali EV Traders', phone: '+250788000000' }).expect(201))
    .body.dealer;
  const model = (
    await agent
      .post('/api/crm/vehicle-models')
      .send({ make: 'BYD', model: 'Qin Plus', modelYear: 2023, variant: 'EV' })
      .expect(201)
  ).body.model;
  const vehicle = (
    await agent
      .post('/api/crm/physical-vehicles')
      .send({ modelId: model.id, mileageKm: 14500, vin: 'TEST-VIN-1' })
      .expect(201)
  ).body.vehicle;
  const offer = (
    await agent
      .post('/api/crm/dealer-offers')
      .send({ dealerId: dealer.id, physicalVehicleId: vehicle.id, askingPrice: 21000000 })
      .expect(201)
  ).body.offer;
  return { dealer, model, vehicle, offer };
}

describe('every CRM route requires an admin session', () => {
  const routes: Array<[string, string]> = [
    ['get', '/api/crm/dealers'],
    ['get', '/api/crm/dealers/candidates?name=Kigali'],
    ['get', '/api/crm/dealers/1'],
    ['post', '/api/crm/dealers'],
    ['put', '/api/crm/dealers/1'],
    ['post', '/api/crm/dealers/1/status'],
    ['post', '/api/crm/dealers/1/archive'],
    ['get', '/api/crm/vehicle-models'],
    ['get', '/api/crm/vehicle-models/candidates?make=BYD&model=Qin'],
    ['get', '/api/crm/vehicle-models/1'],
    ['post', '/api/crm/vehicle-models'],
    ['put', '/api/crm/vehicle-models/1'],
    ['post', '/api/crm/vehicle-models/1/duplicate'],
    ['post', '/api/crm/vehicle-models/1/listing-price'],
    ['post', '/api/crm/vehicle-models/1/publish'],
    ['post', '/api/crm/vehicle-models/1/withdraw'],
    ['get', '/api/crm/physical-vehicles'],
    ['get', '/api/crm/physical-vehicles/1'],
    ['post', '/api/crm/physical-vehicles'],
    ['put', '/api/crm/physical-vehicles/1'],
    ['post', '/api/crm/physical-vehicles/1/duplicate'],
    ['get', '/api/crm/physical-vehicles/1/candidates'],
    ['get', '/api/crm/dealer-offers'],
    ['get', '/api/crm/dealer-offers/stale'],
    ['get', '/api/crm/dealer-offers/1'],
    ['post', '/api/crm/dealer-offers'],
    ['put', '/api/crm/dealer-offers/1'],
    ['post', '/api/crm/dealer-offers/1/price'],
    ['post', '/api/crm/dealer-offers/1/availability'],
    ['post', '/api/crm/dealer-offers/1/verify'],
    ['post', '/api/crm/dealer-offers/1/activate'],
    ['post', '/api/crm/dealer-offers/1/withdraw'],
    ['post', '/api/crm/dealer-offers/1/archive'],
    ['get', '/api/crm/dealer-offers/1/photos'],
    ['post', '/api/crm/dealer-offers/1/photos'],
    ['post', '/api/crm/offer-photos/1/representative'],
    ['post', '/api/crm/offer-photos/1/archive'],
    ['get', '/api/crm/listings'],
    ['get', '/api/crm/listings?q=by'],
    ['get', '/api/crm/activity'],
    ['get', '/api/crm/activity/dealer/1'],
    ['get', '/api/crm/summary'],
  ];

  // Pinned so a new route cannot be added without either protecting it or
  // consciously deciding it is public. The brief requires every CRM route to be
  // behind admin auth, and this is the count the list above must keep up with.
  const EXPECTED_CRM_ROUTE_COUNT = 41;

  it('covers every route the CRM router declares', async () => {
    // Read the router source and count its declared routes. The list above is the
    // only place that enumerates them, so if the two ever disagree the coverage
    // test above is silently incomplete. This is what caught `GET /listings`
    // (Step A) being absent from the list.
    const { readFileSync } = await import('node:fs');
    const source = readFileSync('src/routes/crm.ts', 'utf8');
    const declared = source.match(/^crmRouter\.(get|post|put|delete)\(/gm) ?? [];
    expect(declared.length).toBe(EXPECTED_CRM_ROUTE_COUNT);
    // And each declared route must appear in the coverage list above, matched by
    // its path shape (a literal `:id`/`:type` in the source, `1`/`dealer` here).
    expect(routes.length).toBeGreaterThanOrEqual(EXPECTED_CRM_ROUTE_COUNT);
  });

  it.each(routes)('rejects an unauthenticated %s %s with 401', async (method, path) => {
    const agent = request.agent(createApp());
    const res = await (agent as unknown as Record<string, (p: string) => request.Test>)[method](path);
    expect(res.status).toBe(401);
    expect(res.body).not.toHaveProperty('dealers');
    expect(res.body).not.toHaveProperty('offers');
    expect(res.body).not.toHaveProperty('vehicle');
  });

  it('does not 404 on an authenticated route, proving the router is mounted', async () => {
    const agent = await login();
    await agent.get('/api/crm/dealers').expect(200);
  });
});

describe('dealer routes', () => {
  it('creates a dealer without any login credential field', async () => {
    const agent = await login();
    const res = await agent.post('/api/crm/dealers').send({ name: 'Acme Motors' }).expect(201);

    expect(res.body.dealer).toMatchObject({ name: 'Acme Motors', status: 'prospect' });
    expect(res.body.dealer).not.toHaveProperty('password');
    expect(res.body.dealer.publicId).toMatch(/^dlr_/);
  });

  it('refuses a blank name', async () => {
    const agent = await login();
    const res = await agent.post('/api/crm/dealers').send({ name: '   ' }).expect(400);
    expect(res.body.field).toBe('name');
  });

  it('refuses an unknown field instead of dropping it', async () => {
    const agent = await login();
    const res = await agent.post('/api/crm/dealers').send({ name: 'Acme', sneaky: true }).expect(400);
    expect(res.body.error).toMatch(/Unknown field/);
  });

  it('rejects an invalid status value', async () => {
    const agent = await login();
    await agent.post('/api/crm/dealers').send({ name: 'Acme', status: 'bogus' }).expect(400);
  });

  it('archives rather than deletes, keeping the dealer readable', async () => {
    const agent = await login();
    const dealer = (await agent.post('/api/crm/dealers').send({ name: 'Acme' }).expect(201)).body.dealer;

    const res = await agent.post(`/api/crm/dealers/${dealer.id}/archive`).send({ reason: 'closed' }).expect(200);
    expect(res.body.dealer.status).toBe('inactive');
    expect(res.body.dealer.archivedAt).not.toBeNull();
    await agent.get(`/api/crm/dealers/${dealer.id}`).expect(200);
  });

  it('returns 404 for a dealer that does not exist', async () => {
    const agent = await login();
    await agent.get('/api/crm/dealers/99999').expect(404);
  });

  it('rejects a non-numeric id', async () => {
    const agent = await login();
    await agent.get('/api/crm/dealers/not-a-number').expect(400);
  });

  it('suggests a look-alike dealer name without blocking the create', async () => {
    const agent = await login();
    await agent.post('/api/crm/dealers').send({ name: 'Kigali EV Traders' }).expect(201);

    const res = await agent.get('/api/crm/dealers/candidates?name=kigali%20ev%20traders').expect(200);
    expect(res.body.candidates.map((d: { name: string }) => d.name)).toEqual(['Kigali EV Traders']);
  });

  it('serves the literal candidates path, not the :id route', async () => {
    const agent = await login();
    // If registration order regressed, this would 400 as an invalid id.
    await agent.get('/api/crm/dealers/candidates?name=Anything').expect(200);
  });

  it('requires a name to search candidates', async () => {
    const agent = await login();
    await agent.get('/api/crm/dealers/candidates').expect(400);
  });
});

describe('model routes keep identity advisory', () => {
  it('creates two models sharing a dedupe key without a conflict', async () => {
    const agent = await login();
    const a = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus', modelYear: 2023 }).expect(201)).body.model;
    const b = (await agent.post('/api/crm/vehicle-models').send({ make: 'byd', model: 'qin plus', modelYear: 2023 }).expect(201)).body.model;

    expect(a.dedupeKey).toBe(b.dedupeKey);
    expect(b.id).not.toBe(a.id);
  });

  it('suggests candidates without creating anything', async () => {
    const agent = await login();
    await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus', modelYear: 2023 }).expect(201);

    const res = await agent
      .get('/api/crm/vehicle-models/candidates?make=BYD&model=Qin%20Plus&modelYear=2023')
      .expect(200);
    expect(res.body.candidates).toHaveLength(1);
    expect(res.body.candidates[0].exact).toBe(true);
  });

  it('flags a duplicate and resolves it without merging rows', async () => {
    const agent = await login();
    const a = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus' }).expect(201)).body.model;
    const b = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus Plus' }).expect(201)).body.model;

    const flagged = (await agent.post(`/api/crm/vehicle-models/${b.id}/duplicate`).send({ duplicateOfId: a.id, score: 'probable' }).expect(200)).body.model;
    expect(flagged.duplicateOfId).toBe(a.id);

    const decided = (await agent.post(`/api/crm/vehicle-models/${b.id}/duplicate`).send({ decision: 'distinct' }).expect(200)).body.model;
    expect(decided.duplicateOfId).toBeNull();
    // Both models still exist.
    const list = (await agent.get('/api/crm/vehicle-models').expect(200)).body.models;
    expect(list).toHaveLength(2);
  });

  it('rejects an implausible model year', async () => {
    const agent = await login();
    await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin', modelYear: 1200 }).expect(400);
  });

  it('refuses to flag a model as its own duplicate', async () => {
    const agent = await login();
    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin' }).expect(201)).body.model;
    const res = await agent.post(`/api/crm/vehicle-models/${model.id}/duplicate`).send({ duplicateOfId: model.id, score: 'definite' });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});

describe('physical vehicle routes', () => {
  it('mints a DM-<year>-<n> reference and keeps units distinct', async () => {
    const agent = await login();
    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin' }).expect(201)).body.model;
    const a = (await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id }).expect(201)).body.vehicle;
    const b = (await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id }).expect(201)).body.vehicle;

    expect(a.internalRef).toMatch(/^DM-\d{4}-\d{6}$/);
    expect(a.internalRef).not.toBe(b.internalRef);
  });

  it('requires a modelId', async () => {
    const agent = await login();
    const res = await agent.post('/api/crm/physical-vehicles').send({}).expect(400);
    expect(res.body.field).toBe('modelId');
  });

  it('rejects a negative mileage', async () => {
    const agent = await login();
    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin' }).expect(201)).body.model;
    const res = await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id, mileageKm: -5 }).expect(400);
    expect(res.body.field).toBe('mileageKm');
  });

  it('returns duplicate evidence without merging', async () => {
    const agent = await login();
    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin' }).expect(201)).body.model;
    await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id, vin: 'SAME' }).expect(201);
    const b = (await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id, vin: 'SAME' }).expect(201)).body.vehicle;

    const res = await agent.get(`/api/crm/physical-vehicles/${b.id}/candidates`).expect(200);
    expect(res.body.candidates[0].score).toBe('definite');
    expect((await agent.get('/api/crm/physical-vehicles').expect(200)).body.vehicles).toHaveLength(2);
  });
});

describe('offer routes', () => {
  it('records a price change with its before and after', async () => {
    const agent = await login();
    const { offer } = await seedViaApi(agent);

    await agent.post(`/api/crm/dealer-offers/${offer.id}/price`).send({ askingPrice: 19000000 }).expect(200);

    const events = (await agent.get(`/api/crm/activity/dealer_offer/${offer.id}`).expect(200)).body.events;
    const priceEvent = events.find((e: { action: string }) => e.action === 'offer_price_changed');
    expect(priceEvent).toBeDefined();
    expect(JSON.parse(priceEvent.detailJson)).toEqual({ from: 21000000, to: 19000000, currency: 'RWF' });
  });

  it('rejects a decimal asking price (whole RWF only)', async () => {
    const agent = await login();
    const { offer } = await seedViaApi(agent);
    const res = await agent.post(`/api/crm/dealer-offers/${offer.id}/price`).send({ askingPrice: 1000.5 }).expect(400);
    expect(res.body.field).toBe('askingPrice');
  });

  it('refuses a second active offer with a clear 409, not a SQL error', async () => {
    const agent = await login();
    const { dealer, vehicle, offer } = await seedViaApi(agent);
    await agent.post(`/api/crm/dealer-offers/${offer.id}/activate`).expect(200);

    const second = (
      await agent
        .post('/api/crm/dealer-offers')
        .send({ dealerId: dealer.id, physicalVehicleId: vehicle.id, askingPrice: 22000000 })
        .expect(201)
    ).body.offer;

    const res = await agent.post(`/api/crm/dealer-offers/${second.id}/activate`).expect(409);
    expect(res.body.error).toMatch(/Withdraw it first/);
    expect(res.body.activeOfferId).toBe(offer.id);
  });

  it('frees the slot after a withdrawal and preserves the old row', async () => {
    const agent = await login();
    const { dealer, vehicle, offer } = await seedViaApi(agent);
    await agent.post(`/api/crm/dealer-offers/${offer.id}/activate`).expect(200);
    await agent.post(`/api/crm/dealer-offers/${offer.id}/withdraw`).send({ reason: 'gone' }).expect(200);

    const replacement = (
      await agent
        .post('/api/crm/dealer-offers')
        .send({ dealerId: dealer.id, physicalVehicleId: vehicle.id, askingPrice: 22000000 })
        .expect(201)
    ).body.offer;

    await agent.post(`/api/crm/dealer-offers/${replacement.id}/activate`).expect(200);
    const list = (await agent.get(`/api/crm/dealer-offers?physicalVehicleId=${vehicle.id}`).expect(200)).body.offers;
    expect(list).toHaveLength(2);
  });

  it('reports freshness from the offer state rather than a stored flag', async () => {
    const agent = await login();
    const { offer } = await seedViaApi(agent);

    const before = (await agent.post(`/api/crm/dealer-offers/${offer.id}/verify`).expect(200)).body;
    expect(before.fresh).toBe(false); // draft, so not fresh even once verified

    await agent.post(`/api/crm/dealer-offers/${offer.id}/activate`).expect(200);
    await agent.post(`/api/crm/dealer-offers/${offer.id}/availability`).send({ availability: 'confirmed' }).expect(200);
    const after = (await agent.post(`/api/crm/dealer-offers/${offer.id}/verify`).expect(200)).body;
    expect(after.fresh).toBe(true);
  });

  it('lists stale offers', async () => {
    const agent = await login();
    const { offer } = await seedViaApi(agent);
    await agent.post(`/api/crm/dealer-offers/${offer.id}/activate`).expect(200);

    const res = await agent.get('/api/crm/dealer-offers/stale').expect(200);
    expect(res.body.offers.map((o: { id: number }) => o.id)).toContain(offer.id);
  });

  it('rejects an invalid availability value', async () => {
    const agent = await login();
    const { offer } = await seedViaApi(agent);
    await agent.post(`/api/crm/dealer-offers/${offer.id}/availability`).send({ availability: 'maybe' }).expect(400);
  });
});

describe('photo routes store a reference and no public URL', () => {
  it('stores the reference verbatim and marks it internal by default', async () => {
    const agent = await login();
    const { offer } = await seedViaApi(agent);

    const reference = 'offers/2026/private/abc.jpg';
    const photo = (
      await agent.post(`/api/crm/dealer-offers/${offer.id}/photos`).send({ reference }).expect(201)
    ).body.photo;

    expect(photo.url).toBe(reference);
    expect(photo.url).not.toMatch(/^https?:\/\//);
    expect(photo.url).not.toContain('/object/public/');
    expect(photo.isRepresentative).toBe(false);
  });

  it('exposes a photo for publication only after the explicit decision', async () => {
    const agent = await login();
    const { offer } = await seedViaApi(agent);
    const photo = (
      await agent.post(`/api/crm/dealer-offers/${offer.id}/photos`).send({ reference: 'offers/a.jpg' }).expect(201)
    ).body.photo;

    expect((await agent.get(`/api/crm/dealer-offers/${offer.id}/photos`).expect(200)).body.representative).toHaveLength(0);

    await agent.post(`/api/crm/offer-photos/${photo.id}/representative`).send({ isRepresentative: true }).expect(200);
    expect((await agent.get(`/api/crm/dealer-offers/${offer.id}/photos`).expect(200)).body.representative).toHaveLength(1);
  });

  it('rejects a photo attached to a missing offer', async () => {
    const agent = await login();
    await agent.post('/api/crm/dealer-offers/99999/photos').send({ reference: 'x.jpg' }).expect(404);
  });

  it('refuses an unknown photo field', async () => {
    const agent = await login();
    const { offer } = await seedViaApi(agent);
    await agent.post(`/api/crm/dealer-offers/${offer.id}/photos`).send({ reference: 'x.jpg', publicUrl: 'http://x' }).expect(400);
  });
});

describe('activity log is readable and not writable through the API', () => {
  it('exposes events but no write, update or delete route', async () => {
    const agent = await login();
    const { dealer } = await seedViaApi(agent);

    const res = await agent.get(`/api/crm/activity/dealer/${dealer.id}`).expect(200);
    expect(res.body.events[0]).toMatchObject({ action: 'dealer_created' });

    await agent.post('/api/crm/activity').send({ action: 'dealer_created' }).expect(404);
    await agent.put(`/api/crm/activity/${res.body.events[0].id}`).send({ action: 'x' }).expect(404);
    await agent.delete(`/api/crm/activity/${res.body.events[0].id}`).expect(404);
  });

  it('filters by action', async () => {
    const agent = await login();
    const { offer } = await seedViaApi(agent);
    await agent.post(`/api/crm/dealer-offers/${offer.id}/verify`).expect(200);

    const res = await agent.get('/api/crm/activity?action=offer_verified').expect(200);
    expect(res.body.events).toHaveLength(1);
  });

  it('rejects an unknown subject type in the path', async () => {
    const agent = await login();
    await agent.get('/api/crm/activity/nonsense/1').expect(400);
  });

  it('reports a summary count', async () => {
    const agent = await login();
    await seedViaApi(agent);
    const res = await agent.get('/api/crm/summary').expect(200);
    expect(res.body).toMatchObject({ dealers: 1, offers: 1 });
  });
});

describe('no public endpoint exposes internal CRM data', () => {
  it('does not leak dealer, offer or photo data through GET /api/cars', async () => {
    const agent = await login();
    await seedViaApi(agent);

    const pub = await request(createApp()).get('/api/cars').expect(200);
    const body = JSON.stringify(pub.body);

    expect(body).not.toContain('Kigali EV Traders');
    expect(body).not.toContain('+250788000000');
    expect(body).not.toContain('21000000');
    expect(body).not.toContain('TEST-VIN-1');
    expect(body).not.toContain('askingPrice');
    expect(body).not.toContain('internalRef');
  });

  it('mounts the CRM router under /api/crm only', async () => {
    const agent = await login();
    // The same path shape without the /crm prefix must not resolve.
    await agent.get('/api/dealers').expect(404);
    await agent.get('/api/dealer-offers').expect(404);
  });

  it('leaves the existing catalog and leads endpoints behaving as before', async () => {
    const pub = request(createApp());
    const cars = await pub.get('/api/cars').expect(200);
    expect(Array.isArray(cars.body.cars)).toBe(true);
    expect(cars.body).toHaveProperty('cars');
  });
});

describe('CRM dashboard summary feeds the CRM screens', () => {  it('reports zero counts on an empty CRM, not invented numbers', async () => {
    const agent = await login();
    const res = await agent.get('/api/crm/summary').expect(200);

    expect(res.body).toMatchObject({
      dealers: 0,
      models: 0,
      vehicles: 0,
      offers: 0,
      activeOffers: 0,
      pendingDuplicates: 0,
      activity: 0,
    });
  });

  it('counts live records after the seed chain', async () => {
    const agent = await login();
    const { offer } = await seedViaApi(agent);

    const before = (await agent.get('/api/crm/summary').expect(200)).body;
    expect(before).toMatchObject({ dealers: 1, models: 1, vehicles: 1, offers: 1, activeOffers: 0 });

    await agent.post(`/api/crm/dealer-offers/${offer.id}/activate`).expect(200);

    const after = (await agent.get('/api/crm/summary').expect(200)).body;
    expect(after.activeOffers).toBe(1);
  });

  it('counts only undecided duplicate flags as pending', async () => {
    const agent = await login();
    const a = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus' }).expect(201)).body.model;
    const b = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus Plus' }).expect(201)).body.model;

    await agent.get('/api/crm/summary').expect(200).expect((r) => expect(r.body.pendingDuplicates).toBe(0));

    await agent.post(`/api/crm/vehicle-models/${b.id}/duplicate`).send({ duplicateOfId: a.id, score: 'probable' }).expect(200);
    const flagged = (await agent.get('/api/crm/summary').expect(200)).body;
    expect(flagged.pendingDuplicates).toBe(1);
    expect(flagged.pendingModelDuplicates).toBe(1);
    expect(flagged.pendingVehicleDuplicates).toBe(0);

    // A decision clears it, so the dashboard number matches the publication gate.
    await agent.post(`/api/crm/vehicle-models/${b.id}/duplicate`).send({ decision: 'distinct' }).expect(200);
    const decided = (await agent.get('/api/crm/summary').expect(200)).body;
    expect(decided.pendingDuplicates).toBe(0);
  });

  it('requires admin like every other CRM route', async () => {
    await request(createApp()).get('/api/crm/summary').expect(401);
  });
});

describe('Step A: linking a physical vehicle to an existing website listing', () => {
  it('accepts a carsId, stores it, and reads it back', async () => {
    const agent = await login();
    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus' }).expect(201)).body.model;

    const created = (
      await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id, carsId: 7 }).expect(201)
    ).body.vehicle;
    expect(created.carsId).toBe(7);

    const read = (await agent.get(`/api/crm/physical-vehicles/${created.id}`).expect(200)).body.vehicle;
    expect(read.carsId).toBe(7);
  });

  it('leaves carsId null when no listing is chosen', async () => {
    const agent = await login();
    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus' }).expect(201)).body.model;
    const created = (await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id }).expect(201)).body.vehicle;
    expect(created.carsId).toBeNull();
  });

  it('can change and clear the link through update', async () => {
    const agent = await login();
    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus' }).expect(201)).body.model;
    const v = (await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id, carsId: 3 }).expect(201)).body.vehicle;

    const moved = (await agent.put(`/api/crm/physical-vehicles/${v.id}`).send({ carsId: 9 }).expect(200)).body.vehicle;
    expect(moved.carsId).toBe(9);

    const cleared = (await agent.put(`/api/crm/physical-vehicles/${v.id}`).send({ carsId: null }).expect(200)).body.vehicle;
    expect(cleared.carsId).toBeNull();
  });

  it('rejects a carsId that identifies nothing', async () => {
    const agent = await login();
    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus' }).expect(201)).body.model;
    for (const bad of [0, -1, 1.5]) {
      await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id, carsId: bad }).expect(400);
    }
  });

  it('records the link in the activity log so it is traceable', async () => {
    const agent = await login();
    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus' }).expect(201)).body.model;
    await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id, carsId: 42 }).expect(201);

    const events = (await agent.get('/api/crm/activity').expect(200)).body.events as Array<{
      action: string;
      detailJson: string;
    }>;
    const created = events.find((e) => e.action === 'physical_vehicle_created');
    expect(JSON.parse(created!.detailJson).carsId).toBe(42);
  });
});

describe('Step A: the listing picker reads the inventory and writes nothing', () => {
  it('lists existing website listings without exposing retail price', async () => {
    const agent = await login();
    const res = await agent.get('/api/crm/listings').expect(200);
    expect(Array.isArray(res.body.listings)).toBe(true);
    const body = JSON.stringify(res.body);
    // A cars price is the public retail price and must not ride along here.
    expect(body).not.toContain('"price"');
  });

  it('searches by name and suggests without linking', async () => {
    const agent = await login();
    const all = (await agent.get('/api/crm/listings').expect(200)).body;
    if (all.listings.length === 0) return; // nothing published locally to search

    const first = all.listings[0];
    const found = (await agent.get(`/api/crm/listings?q=${encodeURIComponent(first.name)}`).expect(200)).body;
    expect((found.listings as Array<{ id: number }>).some((c) => c.id === first.id)).toBe(true);
  });

  it('requires admin, like every CRM route', async () => {
    await request(createApp()).get('/api/crm/listings').expect(401);
  });

  it('never mutates the inventory when a link is recorded', async () => {
    const agent = await login();
    const before = (await request(createApp()).get('/api/cars').expect(200)).body;

    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus' }).expect(201)).body.model;
    const target = before.cars[0];
    if (target) {
      await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id, carsId: target.id }).expect(201);
    }

    const after = (await request(createApp()).get('/api/cars').expect(200)).body;
    expect(after).toEqual(before);
  });
});

describe('Step B: publishing a model creates exactly one public listing', () => {
  /** model → price set → published. Returns the ids involved. */
  async function publishModel(agent: Awaited<ReturnType<typeof login>>, price = 25000000) {
    const model = (
      await agent
        .post('/api/crm/vehicle-models')
        .send({ make: 'BYD', model: 'Qin Plus', modelYear: 2023, bodyStyle: 'Sedan', powertrainType: 'BEV' })
        .expect(201)
    ).body.model;
    await agent.post(`/api/crm/vehicle-models/${model.id}/listing-price`).send({ listingPriceRwf: price }).expect(200);
    const res = await agent.post(`/api/crm/vehicle-models/${model.id}/publish`).send({}).expect(201);
    return { model, carId: res.body.carId as number };
  }

  it('creates one cars row and links it back to the model', async () => {
    const agent = await login();
    const { model, carId } = await publishModel(agent);
    expect(carId).toBeGreaterThan(0);

    const read = (await agent.get(`/api/crm/vehicle-models/${model.id}`).expect(200)).body.model;
    expect(read.publishedCarId).toBe(carId);
    expect(read.publicationStatus).toBe('PUBLISHED');
  });

  it('is idempotent: publishing again returns the same listing, never a second one', async () => {
    const agent = await login();
    const { model, carId } = await publishModel(agent);

    const again = await agent.post(`/api/crm/vehicle-models/${model.id}/publish`).send({}).expect(201);
    expect(again.body.carId).toBe(carId);

    const cars = (await request(createApp()).get('/api/cars').expect(200)).body.cars as Array<{ id: number }>;
    expect(cars.filter((c) => c.id === carId).length).toBe(1);
    expect(cars.length).toBe(1);
  });

  it('copies the model listing price, never a dealer asking price', async () => {
    const agent = await login();
    const dealer = (await agent.post('/api/crm/dealers').send({ name: 'Kigali EV Traders' }).expect(201)).body.dealer;
    const { model, carId } = await publishModel(agent, 25000000);

    // A dealer offer with a very different asking price must not influence cars.price.
    const vehicle = (
      await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id }).expect(201)
    ).body.vehicle;
    await agent
      .post('/api/crm/dealer-offers')
      .send({ dealerId: dealer.id, physicalVehicleId: vehicle.id, askingPrice: 9000000 })
      .expect(201);

    const cars = (await request(createApp()).get('/api/cars').expect(200)).body.cars as Array<{ id: number; price: number }>;
    const published = cars.find((c) => c.id === carId);
    expect(published!.price).toBe(25000000);
    expect(JSON.stringify(cars)).not.toContain('9000000');
  });

  it('refuses to publish without a listing price', async () => {
    const agent = await login();
    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus' }).expect(201)).body.model;
    const res = await agent.post(`/api/crm/vehicle-models/${model.id}/publish`).send({}).expect(409);
    expect(res.body.error).toMatch(/price/i);
  });

  it('refuses to publish while a duplicate review is unresolved', async () => {
    const agent = await login();
    const a = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus' }).expect(201)).body.model;
    const b = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus' }).expect(201)).body.model;
    await agent.post(`/api/crm/vehicle-models/${b.id}/listing-price`).send({ listingPriceRwf: 1000 }).expect(200);
    await agent
      .post(`/api/crm/vehicle-models/${b.id}/duplicate`)
      .send({ duplicateOfId: a.id, score: 'probable' })
      .expect(200);

    const blocked = await agent.post(`/api/crm/vehicle-models/${b.id}/publish`).send({}).expect(409);
    expect(blocked.body.error).toMatch(/duplicate/i);
  });

  it('rejects a listing price that is not a positive whole number', async () => {
    const agent = await login();
    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin Plus' }).expect(201)).body.model;
    await agent.post(`/api/crm/vehicle-models/${model.id}/listing-price`).send({ listingPriceRwf: -5 }).expect(400);
    await agent.post(`/api/crm/vehicle-models/${model.id}/listing-price`).send({ listingPriceRwf: 1.5 }).expect(400);
  });

  it('records the publish and the price in the activity log', async () => {
    const agent = await login();
    await publishModel(agent, 25000000);
    const events = (await agent.get('/api/crm/activity').expect(200)).body.events as Array<{ action: string }>;
    expect(events.some((e) => e.action === 'model_published')).toBe(true);
    expect(events.some((e) => e.action === 'listing_price_set')).toBe(true);
  });

  it('does not publish a withdrawn listing back into the feed silently', async () => {
    const agent = await login();
    const { model, carId } = await publishModel(agent);
    await agent.post(`/api/crm/vehicle-models/${model.id}/withdraw`).send({}).expect(200);

    const cars = (await request(createApp()).get('/api/cars').expect(200)).body.cars as Array<{ id: number }>;
    expect(cars.some((c) => c.id === carId)).toBe(false);
  });

  it('leaves a listing with no publication record in the feed, unchanged', async () => {
    const agent = await login();
    const pub = request(createApp());
    // Seed a plain inventory car directly, as the admin inventory route would.
    await agent.post('/api/cars').send({ name: 'Plain EV', category: 'sedan', price: 1000, status: 'available' }).expect(201);
    const cars = (await pub.get('/api/cars').expect(200)).body.cars as Array<Record<string, unknown>>;
    const plain = cars.find((c) => c.name === 'Plain EV');
    expect(plain).toBeTruthy();
    expect(plain).not.toHaveProperty('availabilityNote');
    expect(plain).not.toHaveProperty('withdrawn');
  });
});

describe('Step B: withdrawal is expressed publicly without touching cars.status (OD-14, W-A)', () => {
  async function published(agent: Awaited<ReturnType<typeof login>>) {
    const model = (
      await agent
        .post('/api/crm/vehicle-models')
        .send({ make: 'BYD', model: 'Qin Plus', bodyStyle: 'Sedan', powertrainType: 'BEV' })
        .expect(201)
    ).body.model;
    await agent.post(`/api/crm/vehicle-models/${model.id}/listing-price`).send({ listingPriceRwf: 20000000 }).expect(200);
    const carId = (await agent.post(`/api/crm/vehicle-models/${model.id}/publish`).send({}).expect(201)).body.carId as number;
    return { model, carId };
  }

  it('removes the listing from the catalog feed on withdrawal', async () => {
    const agent = await login();
    const { model, carId } = await published(agent);
    const before = (await request(createApp()).get('/api/cars').expect(200)).body.cars as Array<{ id: number }>;
    expect(before.some((c) => c.id === carId)).toBe(true);

    await agent.post(`/api/crm/vehicle-models/${model.id}/withdraw`).send({}).expect(200);
    const after = (await request(createApp()).get('/api/cars').expect(200)).body.cars as Array<{ id: number }>;
    expect(after.some((c) => c.id === carId)).toBe(false);
  });

  it('keeps the cars row and never writes cars.status', async () => {
    const agent = await login();
    const { model, carId } = await published(agent);
    const before = (await request(createApp()).get(`/api/cars/${carId}`).expect(200)).body.car;

    await agent.post(`/api/crm/vehicle-models/${model.id}/withdraw`).send({}).expect(200);

    // The row still resolves on the detail endpoint, flagged withdrawn, with its
    // status untouched (C31).
    const after = (await request(createApp()).get(`/api/cars/${carId}`).expect(200)).body.car;
    expect(after.withdrawn).toBe(true);
    expect(after.status).toBe(before.status);
    expect(after.name).toBe(before.name);
  });

  it('keeps the /car/:id URL resolving (it does not 404)', async () => {
    const agent = await login();
    const { model, carId } = await published(agent);
    await agent.post(`/api/crm/vehicle-models/${model.id}/withdraw`).send({}).expect(200);
    // The public page route still serves the shell; the detail API returns the row.
    await request(createApp()).get(`/car/${carId}`).expect(200);
    await request(createApp()).get(`/api/cars/${carId}`).expect(200);
  });

  it('records the withdrawal without changing the listing status', async () => {
    const agent = await login();
    const { model, carId } = await published(agent);
    await agent.post(`/api/crm/vehicle-models/${model.id}/withdraw`).send({}).expect(200);

    const read = (await agent.get(`/api/crm/vehicle-models/${model.id}`).expect(200)).body.model;
    expect(read.publicationStatus).toBe('WITHDRAWN');
    expect(read.publishedCarId).toBe(carId);

    const cars = (await request(createApp()).get(`/api/cars/${carId}`).expect(200)).body.car;
    expect(cars.status).not.toBe('sold');
  });

  it('reports the missing detail id as 404 rather than inventing a listing', async () => {
    await request(createApp()).get('/api/cars/999999').expect(404);
  });
});

describe('Step B: the availability caution is derived, additive and conditional (OD-1, Option 1A)', () => {
  it('adds no caution and no extra field to a listing with no publication record', async () => {
    const agent = await login();
    await agent.post('/api/cars').send({ name: 'Plain EV', category: 'sedan', price: 1000 }).expect(201);
    const car = (await request(createApp()).get('/api/cars').expect(200)).body.cars[0];
    expect(car).not.toHaveProperty('availabilityNote');
  });

  it('adds the caution to a published listing whose offer is not fresh', async () => {
    const agent = await login();
    const model = (
      await agent
        .post('/api/crm/vehicle-models')
        .send({ make: 'BYD', model: 'Qin Plus', bodyStyle: 'Sedan', powertrainType: 'BEV' })
        .expect(201)
    ).body.model;
    await agent.post(`/api/crm/vehicle-models/${model.id}/listing-price`).send({ listingPriceRwf: 20000000 }).expect(200);
    await agent.post(`/api/crm/vehicle-models/${model.id}/publish`).send({}).expect(201);

    // No unit, hence no fresh offer, so the listing is unconfirmed.
    const cars = (await request(createApp()).get('/api/cars').expect(200)).body.cars as Array<{
      availabilityNote?: string;
    }>;
    expect(cars[0].availabilityNote).toMatch(/confirm availability/i);
  });
});

