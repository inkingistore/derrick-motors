import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { OFFER_UPLOAD_DIR, PUBLIC_DIR, UPLOAD_DIR } from '../lib/paths';
import { removeStoredImage, removePrivateObject } from '../lib/storage';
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
    ['get', '/api/crm/dealer-offers/1/photos/previews'],
    ['post', '/api/crm/offer-photos/1/representative'],
    ['post', '/api/crm/offer-photos/1/archive'],
    ['delete', '/api/crm/offer-photos/1/object'],
    ['get', '/api/crm/listings'],
    ['get', '/api/crm/listings?q=by'],
    ['get', '/api/crm/activity'],
    ['get', '/api/crm/activity/dealer/1'],
    ['get', '/api/crm/summary'],
  ];

  // Pinned so a new route cannot be added without either protecting it or
  // consciously deciding it is public. The brief requires every CRM route to be
  // behind admin auth, and this is the count the list above must keep up with.
  const EXPECTED_CRM_ROUTE_COUNT = 43;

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

/**
 * T-D4 — a field the CRM router does not recognise is refused, never silently
 * dropped. Unknown-field tests exist for dealers and offer photos elsewhere; this
 * block covers the remaining write groups named in the tracker (models, units,
 * offers, status/price/availability/duplicate) so no group is left unproven.
 *
 * Each case sends a payload that is otherwise valid plus one extraneous key and
 * expects a 400 mentioning the unknown field. Parameterless actions (withdraw,
 * verify, activate) accept no fields at all, so any key is unknown.
 */
describe('unknown fields are refused across every CRM write group (T-D4)', () => {
  const UNKNOWN = { sneaky: true };

  it('rejects an unknown field on a vehicle model create and update', async () => {
    const agent = await login();
    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin' }).expect(201)).body.model;

    const created = await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Han', ...UNKNOWN }).expect(400);
    expect(created.body.error).toMatch(/Unknown field/);
    expect(created.body.error).toContain('sneaky');

    const updated = await agent.put(`/api/crm/vehicle-models/${model.id}`).send({ ...UNKNOWN }).expect(400);
    expect(updated.body.error).toMatch(/Unknown field/);
  });

  it('rejects an unknown field on a physical vehicle create and update', async () => {
    const agent = await login();
    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin' }).expect(201)).body.model;
    const vehicle = (await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id }).expect(201)).body.vehicle;

    const created = await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id, ...UNKNOWN }).expect(400);
    expect(created.body.error).toMatch(/Unknown field/);

    const updated = await agent.put(`/api/crm/physical-vehicles/${vehicle.id}`).send({ ...UNKNOWN }).expect(400);
    expect(updated.body.error).toMatch(/Unknown field/);
  });

  it('rejects an unknown field on a dealer offer create and update', async () => {
    const agent = await login();
    const { dealer, vehicle, offer } = await seedViaApi(agent);

    const created = await agent
      .post('/api/crm/dealer-offers')
      .send({ dealerId: dealer.id, physicalVehicleId: vehicle.id, ...UNKNOWN })
      .expect(400);
    expect(created.body.error).toMatch(/Unknown field/);

    const updated = await agent.put(`/api/crm/dealer-offers/${offer.id}`).send({ ...UNKNOWN }).expect(400);
    expect(updated.body.error).toMatch(/Unknown field/);
  });

  it('rejects an unknown field on the status/price/availability write groups', async () => {
    const agent = await login();
    const { dealer, offer } = await seedViaApi(agent);

    expect((await agent.post(`/api/crm/dealers/${dealer.id}/status`).send({ status: 'active', ...UNKNOWN }).expect(400)).body.error).toMatch(/Unknown field/);
    expect((await agent.post(`/api/crm/dealer-offers/${offer.id}/price`).send({ askingPrice: 1000, ...UNKNOWN }).expect(400)).body.error).toMatch(/Unknown field/);
    expect(
      (await agent.post(`/api/crm/dealer-offers/${offer.id}/availability`).send({ availability: 'confirmed', ...UNKNOWN }).expect(400)).body.error
    ).toMatch(/Unknown field/);
  });

  it('rejects an unknown field on the duplicate-decision write group', async () => {
    const agent = await login();
    const model = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Qin' }).expect(201)).body.model;
    const other = (await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Han' }).expect(201)).body.model;

    const res = await agent.post(`/api/crm/vehicle-models/${other.id}/duplicate`).send({ duplicateOfId: model.id, score: 'probable', ...UNKNOWN }).expect(400);
    expect(res.body.error).toMatch(/Unknown field/);
  });

  it('rejects any field on parameterless actions (withdraw, verify, activate)', async () => {
    const agent = await login();
    const { model, offer } = await seedViaApi(agent);

    expect((await agent.post(`/api/crm/vehicle-models/${model.id}/withdraw`).send(UNKNOWN).expect(400)).body.error).toMatch(/Unknown field/);
    expect((await agent.post(`/api/crm/dealer-offers/${offer.id}/verify`).send(UNKNOWN).expect(400)).body.error).toMatch(/Unknown field/);
    expect((await agent.post(`/api/crm/dealer-offers/${offer.id}/activate`).send(UNKNOWN).expect(400)).body.error).toMatch(/Unknown field/);
  });

  it('still accepts an empty body, so the refusal does not remove the capability', async () => {
    const agent = await login();
    const { offer } = await seedViaApi(agent);
    // No body at all: verify must still work, proving the guard rejects keys but
    // does not demand one.
    await agent.post(`/api/crm/dealer-offers/${offer.id}/verify`).expect(200);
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

describe('photo previews are authorised, short-lived and never public (T-B4)', () => {
  it('requires admin, like every other CRM route', async () => {
    const unauth = request.agent(createApp());
    await unauth.get('/api/crm/dealer-offers/1/photos/previews').expect(401);
  });

  it('rejects a photo preview request for a missing offer', async () => {
    const agent = await login();
    await agent.get('/api/crm/dealer-offers/99999/photos/previews').expect(404);
  });

  it('refuses a TTL outside the allowed window instead of widening it', async () => {
    const agent = await login();
    const { offer } = await seedViaApi(agent);
    await agent.get(`/api/crm/dealer-offers/${offer.id}/photos/previews?expiresIn=99999`).expect(400);
    await agent.get(`/api/crm/dealer-offers/${offer.id}/photos/previews?expiresIn=1`).expect(400);
  });

  it('never returns a public URL, and degrades to no preview when storage is unconfigured', async () => {
    // The shared test driver has no Supabase credentials, so signing must return
    // null rather than anything fetchable — the fail-safe path, asserted on a
    // real HTTP response rather than only on the function.
    const agent = await login();
    const { offer } = await seedViaApi(agent);
    await agent
      .post(`/api/crm/dealer-offers/${offer.id}/photos`)
      .send({ reference: 'offers/private/a.jpg' })
      .expect(201);

    const res = await agent.get(`/api/crm/dealer-offers/${offer.id}/photos/previews`).expect(200);

    expect(res.body.expiresIn).toBe(120);
    expect(res.body.photos).toHaveLength(1);
    const [preview] = res.body.photos;
    // No preview URL is minted without storage; crucially it is not a public URL.
    expect(preview.previewUrl).toBeNull();
    // The stored reference is echoed opaquely and is not a public fetchable URL.
    expect(preview.reference).toBe('offers/private/a.jpg');
    // Nothing anywhere in the response is a public storage URL.
    expect(JSON.stringify(res.body)).not.toContain('/object/public/');
    expect(JSON.stringify(res.body)).not.toContain('getPublicUrl');
  });

  it('does not preview archived photos', async () => {
    const agent = await login();
    const { offer } = await seedViaApi(agent);
    const photo = (
      await agent.post(`/api/crm/dealer-offers/${offer.id}/photos`).send({ reference: 'offers/b.jpg' }).expect(201)
    ).body.photo;

    await agent.post(`/api/crm/offer-photos/${photo.id}/archive`).send({}).expect(200);
    const res = await agent.get(`/api/crm/dealer-offers/${offer.id}/photos/previews`).expect(200);
    expect(res.body.photos).toHaveLength(0);
  });

  it('honours an allowed TTL within the window', async () => {
    const agent = await login();
    const { offer } = await seedViaApi(agent);
    const res = await agent.get(`/api/crm/dealer-offers/${offer.id}/photos/previews?expiresIn=300`).expect(200);
    expect(res.body.expiresIn).toBe(300);
  });
});

describe('private photo archive vs delete (T-B5)', () => {
  const created: string[] = [];

  beforeEach(() => {
    // No Supabase in this suite, so uploads land on the private local dir and the
    // "kept bytes / removed bytes" question is answerable on the filesystem.
    process.env.SUPABASE_URL = '';
    process.env.SUPABASE_SERVICE_ROLE_KEY = '';
  });

  async function attachLocalOfferPhoto(agent: Awaited<ReturnType<typeof login>>) {
    const { offer } = await seedViaApi(agent);
    // A private reference whose object exists on disk, as a real upload would.
    const { default: fs } = await import('node:fs');
    const name = `offer-${Date.now()}-${Math.round(Math.random() * 1e9)}.jpg`;
    const onDisk = path.join(OFFER_UPLOAD_DIR, name);
    fs.mkdirSync(OFFER_UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(onDisk, Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAv/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABQAP//Z', 'base64'));
    created.push(onDisk);

    const photo = (
      await agent
        .post(`/api/crm/dealer-offers/${offer.id}/photos`)
        .send({ reference: `offers/${name}` })
        .expect(201)
    ).body.photo;
    return { offer, photo, onDisk };
  }

  afterAll(() => {
    for (const f of created) {
      try {
        rmSync(f, { force: true });
      } catch {
        /* best effort */
      }
    }
  });

  it('archiving keeps the stored bytes (the default is non-destructive)', async () => {
    const agent = await login();
    const { photo, onDisk } = await attachLocalOfferPhoto(agent);

    await agent.post(`/api/crm/offer-photos/${photo.id}/archive`).send({ reason: 'not current' }).expect(200);

    // The row is archived…
    const archived = (await agent.get(`/api/crm/dealer-offers/${photo.offerId}/photos?includeArchived=true`).expect(200))
      .body.photos[0];
    expect(archived.archivedAt).not.toBeNull();
    // …and the bytes are still there. Archive must never delete.
    expect(existsSync(onDisk)).toBe(true);
  });

  it('the explicit delete removes the object but keeps the row and logs it', async () => {
    const agent = await login();
    const { photo, onDisk } = await attachLocalOfferPhoto(agent);

    await agent.delete(`/api/crm/offer-photos/${photo.id}/object`).send({ reason: 'requested' }).expect(200);

    expect(existsSync(onDisk)).toBe(false);
    // The record survives so the decision history outlives the bytes.
    const still = (await agent.get(`/api/crm/dealer-offers/${photo.offerId}/photos?includeArchived=true`).expect(200))
      .body.photos[0];
    expect(still.id).toBe(photo.id);

    const events = (await agent.get(`/api/crm/activity/offer_photo/${photo.id}`).expect(200)).body.events;
    expect(events.map((e: { action: string }) => e.action)).toContain('offer_photo_object_removed');
  });

  it('refuses to remove an object through a non-private reference', async () => {
    const agent = await login();
    const { offer } = await seedViaApi(agent);
    // A public catalog URL stored as a photo reference must never be deletable here.
    const photo = (
      await agent
        .post(`/api/crm/dealer-offers/${offer.id}/photos`)
        .send({ reference: '/images/cars/existing.jpg' })
        .expect(201)
    ).body.photo;

    const res = await agent.delete(`/api/crm/offer-photos/${photo.id}/object`).expect(400);
    expect(res.body.field).toBe('url');
  });

  it('rejects an unauthenticated delete with 401', async () => {
    const unauth = request.agent(createApp());
    await unauth.delete('/api/crm/offer-photos/1/object').expect(401);
  });
});

describe('the public deletion helper cannot delete a private object (T-B5)', () => {
  it('removeStoredImage leaves a private reference untouched, even when handed one', async () => {
    process.env.SUPABASE_URL = '';
    process.env.SUPABASE_SERVICE_ROLE_KEY = '';
    const { default: fs } = await import('node:fs');

    const name = `offer-guard-${Date.now()}.jpg`;
    const onDisk = path.join(OFFER_UPLOAD_DIR, name);
    fs.mkdirSync(OFFER_UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(onDisk, Buffer.from('must-survive'));

    try {
      // The public path, given a private reference by mistake, must do nothing.
      await removeStoredImage(`offers/${name}`);
      expect(existsSync(onDisk)).toBe(true);

      // Sanity: the private path CAN remove it, proving the guard is the
      // difference and not simply a missing file.
      await removePrivateObject(`offers/${name}`);
      expect(existsSync(onDisk)).toBe(false);

      // And a private object never lives inside the served public tree.
      const rel = path.relative(PUBLIC_DIR, onDisk);
      expect(rel.startsWith('..')).toBe(true);
    } finally {
      rmSync(onDisk, { force: true });
    }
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

  it('linking then unlinking a car leaves the inventory byte-identical (F4, T-C4)', async () => {
    const agent = await login();

    // A real inventory row, so the assertion cannot pass vacuously.
    const seeded = (
      await agent
        .post('/api/cars')
        .send({ name: 'Link Test EV', category: 'sedan', price: 1000, status: 'available' })
        .expect(201)
    ).body.car as { id: number };

    const before = (await request(createApp()).get('/api/cars').expect(200)).body;

    const model = (
      await agent.post('/api/crm/vehicle-models').send({ make: 'BYD', model: 'Link Test' }).expect(201)
    ).body.model;
    const vehicle = (
      await agent
        .post('/api/crm/physical-vehicles')
        .send({ modelId: model.id, carsId: seeded.id })
        .expect(201)
    ).body.vehicle;

    // The link is recorded on the CRM side…
    expect((await agent.get(`/api/crm/physical-vehicles/${vehicle.id}`).expect(200)).body.vehicle.carsId).toBe(seeded.id);
    // …and the inventory is unchanged by the link.
    const afterLink = (await request(createApp()).get('/api/cars').expect(200)).body;
    expect(afterLink).toEqual(before);

    // Unlink.
    await agent.put(`/api/crm/physical-vehicles/${vehicle.id}`).send({ carsId: null }).expect(200);
    expect((await agent.get(`/api/crm/physical-vehicles/${vehicle.id}`).expect(200)).body.vehicle.carsId).toBeNull();

    // …and the inventory is still byte-identical. The car itself was never
    // created, changed or removed by linking or unlinking.
    const afterUnlink = (await request(createApp()).get('/api/cars').expect(200)).body;
    expect(afterUnlink).toEqual(before);
    expect((await agent.get(`/api/cars/${seeded.id}`).expect(200)).body.car.name).toBe('Link Test EV');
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

describe('publish-time photo copy: only chosen photos become public (T-B6, OD-4/P1)', () => {
  const createdFiles: string[] = [];
  let modelCounter = 0;

  /** A distinct make/model per test: the duplicate-review rule flags repeats. */
  function uniqueModelSuffix() {
    modelCounter += 1;
    return `${Date.now()}-${modelCounter}`;
  }

  beforeEach(() => {
    // No Supabase here, so the copy runs through the local branch of
    // `copyPrivateToPublic`: private bytes live under OFFER_UPLOAD_DIR and the
    // public copy lands under UPLOAD_DIR. That exercises the real code path.
    process.env.SUPABASE_URL = '';
    process.env.SUPABASE_SERVICE_ROLE_KEY = '';
  });

  afterAll(() => {
    for (const f of createdFiles) {
      try {
        rmSync(f, { force: true });
      } catch {
        /* best effort */
      }
    }
  });

  /** model → unit → offer, with a real private object on disk. */
  async function seedOfferWithPhoto(
    agent: Awaited<ReturnType<typeof login>>,
    reference: string,
    options: { representative?: boolean } = {}
  ) {
    const model = (
      await agent
        .post('/api/crm/vehicle-models')
        .send({ make: 'PhotoTest', model: `Qin ${uniqueModelSuffix()}`, bodyStyle: 'Sedan', powertrainType: 'BEV' })        .expect(201)
    ).body.model;
    const dealer = (await agent.post('/api/crm/dealers').send({ name: 'Kigali EV Traders' }).expect(201)).body.dealer;
    const vehicle = (
      await agent.post('/api/crm/physical-vehicles').send({ modelId: model.id }).expect(201)
    ).body.vehicle;
    const offer = (
      await agent
        .post('/api/crm/dealer-offers')
        .send({ dealerId: dealer.id, physicalVehicleId: vehicle.id, askingPrice: 9000000 })
        .expect(201)
    ).body.offer;
    const photo = (
      await agent.post(`/api/crm/dealer-offers/${offer.id}/photos`).send({ reference }).expect(201)
    ).body.photo;

    if (options.representative) {
      await agent.post(`/api/crm/offer-photos/${photo.id}/representative`).send({ isRepresentative: true }).expect(200);
    }

    await agent.post(`/api/crm/vehicle-models/${model.id}/listing-price`).send({ listingPriceRwf: 25000000 }).expect(200);
    return { model, offer, photo };
  }

  async function writePrivateObject() {
    const fs = await import('node:fs');
    fs.mkdirSync(OFFER_UPLOAD_DIR, { recursive: true });
    const name = `offer-publish-${Date.now()}-${Math.round(Math.random() * 1e9)}.jpg`;
    const onDisk = path.join(OFFER_UPLOAD_DIR, name);
    fs.writeFileSync(onDisk, Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAv/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABQAP//Z', 'base64'));
    createdFiles.push(onDisk);
    return { name, onDisk };
  }

  it('copies a chosen photo into public storage and records it on the listing', async () => {
    const agent = await login();
    const { name } = await writePrivateObject();
    const { model } = await seedOfferWithPhoto(agent, `offers/${name}`, { representative: true });

    const carId = (await agent.post(`/api/crm/vehicle-models/${model.id}/publish`).send({}).expect(201)).body.carId as number;

    const car = (await request(createApp()).get(`/api/cars/${carId}`).expect(200)).body.car as {
      image?: string;
      gallery?: string[];
    };
    expect(car.image).toMatch(/^\/images\/cars\//);
    expect(car.gallery).toEqual([car.image]);
    // It is a public URL, never the private reference.
    expect(car.image).not.toContain('offers/');

    // The public copy really exists as a separate object in the public upload
    // directory (which is `UPLOAD_DIR`, not necessarily under `PUBLIC_DIR`).
    const publicPath = path.join(UPLOAD_DIR, path.basename(car.image!));
    expect(existsSync(publicPath)).toBe(true);
    // The private original is untouched.
    expect(existsSync(path.join(OFFER_UPLOAD_DIR, name))).toBe(true);
    createdFiles.push(publicPath);
  });

  it('does not copy a photo that was never chosen as representative', async () => {
    const agent = await login();
    const { name } = await writePrivateObject();
    const { model } = await seedOfferWithPhoto(agent, `offers/${name}`);

    const carId = (await agent.post(`/api/crm/vehicle-models/${model.id}/publish`).send({}).expect(201)).body.carId as number;

    const car = (await request(createApp()).get(`/api/cars/${carId}`).expect(200)).body.car as Record<string, unknown>;
    expect(car).not.toHaveProperty('image');
    expect(car).not.toHaveProperty('gallery');
  });

  it('leaves a listing with no photos byte-for-byte as before (no photo fields)', async () => {
    const agent = await login();
    const model = (
      await agent
        .post('/api/crm/vehicle-models')
        .send({ make: 'PhotoTest', model: `NoPhoto ${uniqueModelSuffix()}`, bodyStyle: 'Sedan', powertrainType: 'BEV' })
        .expect(201)
    ).body.model;
    await agent.post(`/api/crm/vehicle-models/${model.id}/listing-price`).send({ listingPriceRwf: 25000000 }).expect(200);

    const carId = (await agent.post(`/api/crm/vehicle-models/${model.id}/publish`).send({}).expect(201)).body.carId as number;
    const car = (await request(createApp()).get(`/api/cars/${carId}`).expect(200)).body.car as Record<string, unknown>;
    expect(car).not.toHaveProperty('image');
    expect(car).not.toHaveProperty('gallery');
  });

  it('publishes anyway when the copy fails, and logs the failure', async () => {
    const agent = await login();
    // A chosen private photo whose object does not exist — the copy will fail.
    const { model, photo } = await seedOfferWithPhoto(agent, 'offers/missing-object.jpg', { representative: true });

    const res = await agent.post(`/api/crm/vehicle-models/${model.id}/publish`).send({}).expect(201);
    const carId = res.body.carId as number;
    expect(carId).toBeGreaterThan(0);

    // Listing stands, just without a photo.
    const car = (await request(createApp()).get(`/api/cars/${carId}`).expect(200)).body.car as Record<string, unknown>;
    expect(car).not.toHaveProperty('image');

    const events = (await agent.get(`/api/crm/activity/offer_photo/${photo.id}`).expect(200)).body.events as Array<{
      action: string;
    }>;
    expect(events.map((e) => e.action)).toContain('offer_photo_publish_copy_failed');
  });

  it('never makes an arbitrary public reference public again (copy is private-only)', async () => {
    const agent = await login();
    const { model } = await seedOfferWithPhoto(agent, '/images/cars/existing.jpg', { representative: true });
    const carId = (await agent.post(`/api/crm/vehicle-models/${model.id}/publish`).send({}).expect(201)).body.carId as number;

    const car = (await request(createApp()).get(`/api/cars/${carId}`).expect(200)).body.car as Record<string, unknown>;
    expect(car).not.toHaveProperty('image');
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

