import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { db } from '../db/connection';
import { createApp } from '../app';
import { config } from '../config';
import { __registerProvider, __unregisterProvider } from '../services/charging/providers';
import { __resetSyncState, syncProvider } from '../services/charging/sync';
import type { ChargingProviderAdapter, NormalizedStation } from '../services/charging/types';

let app: Express;

/** A DC hub, an AC-only site, and a fast charger far away in Musanze. */
function station(overrides: Partial<NormalizedStation>): NormalizedStation {
  return {
    providerKey: 'apinet',
    externalId: 'S-1',
    name: 'Kigali Hub',
    operator: 'Test Operator',
    address: 'KN 1 St',
    city: 'Kigali',
    country: 'RW',
    postalCode: null,
    latitude: -1.9441,
    longitude: 30.0619,
    geoAccuracyM: null,
    accessType: 'public',
    reservations: false,
    openingHours: null,
    evses: [
      {
        externalId: 'E-1',
        name: null,
        status: 'UNKNOWN',
        statusKnown: false,
        statusUpdatedAt: null,
        connectors: [
          {
            externalId: 'C-1',
            evseExternalId: 'E-1',
            connectorType: 'CCS2',
            format: 'DC',
            powerType: 'DC',
            maxPowerKw: 60,
            nominalVoltageV: null,
            nominalCurrentA: null,
            quantity: 1,
            status: 'UNKNOWN',
            statusKnown: false,
            statusUpdatedAt: null,
            tariffIds: [],
          },
        ],
      },
    ],
    tariffs: [],
    status: 'UNKNOWN',
    statusKnown: false,
    statusLive: false,
    statusUpdatedAt: null,
    lastUpdated: '2026-01-01T00:00:00Z',
    sourceUrl: null,
    sourceLicense: null,
    sourceAttribution: 'Test Operator',
    raw: null,
    ...overrides,
  };
}

const apiAdapter = (stations: NormalizedStation[]): ChargingProviderAdapter => ({
  key: 'apinet',
  displayName: 'Fake API Network',
  kind: 'rest',
  accessNote: 'test adapter',
  isConfigured: () => true,
  async fetchSnapshot() {
    return { stations, skipped: [], httpRequests: 1 };
  },
});

async function resetTables(): Promise<void> {
  for (const table of [
    'charging_status',
    'charging_tariffs',
    'charging_connectors',
    'charging_evses',
    'charging_station_claims',
    'charging_stations',
    'charging_sync_runs',
    'charging_data_sources',
  ]) {
    await db.exec(`DELETE FROM ${table}`);
  }
}

beforeAll(() => {
  app = createApp();
});

beforeEach(async () => {
  await resetTables();
  __resetSyncState();
});

afterAll(() => {
  __unregisterProvider('apinet');
});

async function seed(stations: NormalizedStation[]): Promise<void> {
  __registerProvider(apiAdapter(stations));
  const outcome = await syncProvider('apinet');
  expect(outcome.status).toBe('success');
}

describe('GET /api/charging/stations', () => {
  it('returns a provider-agnostic payload with honest coverage wording', async () => {
    await seed([station({})]);

    const res = await request(app).get('/api/charging/stations');

    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
    expect(res.body.coverageNote).toContain('connected networks and data sources');
    // Never promise the whole country.
    expect(res.body.coverageNote).not.toMatch(/all charging stations/i);
  });

  it('does not leak provider keys, endpoints or credentials', async () => {
    __registerProvider({
      key: 'secretnet',
      displayName: 'Secret Net',
      kind: 'ocpi',
      accessNote: 'test',
      isConfigured: () => true,
      async fetchSnapshot() {
        return { stations: [station({ providerKey: 'secretnet', externalId: 'X-1' })], skipped: [], httpRequests: 1 };
      },
    });
    await syncProvider('secretnet');

    const res = await request(app).get('/api/charging/stations');
    const body = JSON.stringify(res.body);

    expect(body).not.toContain('secretnet');
    expect(body).not.toContain('provider_key');
    expect(res.body.stations[0]).not.toHaveProperty('providerKey');
    __unregisterProvider('secretnet');
  });

  it('reports "Availability unavailable" when the provider has no live status', async () => {
    await seed([station({})]);

    const res = await request(app).get('/api/charging/stations');
    const hub = res.body.stations[0];

    expect(hub.availability).toBe('Availability unavailable');
    expect(hub.availabilityIsLive).toBe(false);
  });

  it('publishes a real status only when the provider supplied one live', async () => {
    await seed([
      station({
        status: 'AVAILABLE',
        statusKnown: true,
        statusLive: true,
        statusUpdatedAt: '2026-01-01T10:00:00Z',
      }),
    ]);

    const res = await request(app).get('/api/charging/stations');

    expect(res.body.stations[0].availability).toBe('AVAILABLE');
    expect(res.body.stations[0].availabilityIsLive).toBe(true);
  });

  it('does not publish a non-live status as if it were current', async () => {
    await seed([
      station({
        status: 'OUT_OF_ORDER',
        statusKnown: true,
        statusLive: false,
        statusUpdatedAt: '2020-01-01T10:00:00Z',
      }),
    ]);

    const res = await request(app).get('/api/charging/stations');

    expect(res.body.stations[0].availability).toBe('Availability unavailable');
    expect(res.body.stations[0].availabilityIsLive).toBe(false);
  });

  it('exposes connector detail for vehicle compatibility checks', async () => {
    await seed([station({})]);

    const res = await request(app).get('/api/charging/stations');
    const hub = res.body.stations[0];

    expect(hub.connectors[0]).toMatchObject({ type: 'CCS2', powerType: 'DC', maxPowerKw: 60 });
    expect(hub.hasDc).toBe(true);
    expect(hub.maxPowerKw).toBe(60);
  });
});

describe('station filters', () => {
  beforeEach(async () => {
    await seed([
      station({ externalId: 'A', name: 'Kigali Hub', city: 'Kigali' }),
      station({
        externalId: 'B',
        name: 'Kigali AC Site',
        city: 'Kigali',
        latitude: -1.95,
        longitude: 30.07,
        evses: [
          {
            externalId: 'E-2',
            name: null,
            status: 'UNKNOWN',
            statusKnown: false,
            statusUpdatedAt: null,
            connectors: [
              {
                externalId: 'C-2',
                evseExternalId: 'E-2',
                connectorType: 'TYPE2',
                format: 'AC',
                powerType: 'AC',
                maxPowerKw: 22,
                nominalVoltageV: null,
                nominalCurrentA: null,
                quantity: 2,
                status: 'UNKNOWN',
                statusKnown: false,
                statusUpdatedAt: null,
                tariffIds: [],
              },
            ],
          },
        ],
      }),
      station({
        externalId: 'C',
        name: 'Musanze Depot',
        city: 'Musanze',
        latitude: -1.51,
        longitude: 29.75,
      }),
    ]);
  });

  it('filters by city', async () => {
    const res = await request(app).get('/api/charging/stations?city=Musanze');
    expect(res.body.count).toBe(1);
    expect(res.body.stations[0].name).toBe('Musanze Depot');
  });

  it('filters by connector type using aliases', async () => {
    const res = await request(app).get('/api/charging/stations?connector_type=Type%202');
    expect(res.body.count).toBe(1);
    expect(res.body.stations[0].name).toBe('Kigali AC Site');
  });

  it('filters by power type', async () => {
    const res = await request(app).get('/api/charging/stations?power_type=ac');
    expect(res.body.count).toBe(1);
    expect(res.body.stations[0].connectors[0].type).toBe('TYPE2');
  });

  it('filters by minimum power', async () => {
    const res = await request(app).get('/api/charging/stations?min_power_kw=50');
    expect(res.body.count).toBe(2);
    expect(res.body.stations.map((s: { name: string }) => s.name)).not.toContain('Kigali AC Site');
  });

  it('filters by bounding box', async () => {
    const res = await request(app).get('/api/charging/stations?bbox=-2.0,30.0,-1.9,30.2');
    expect(res.body.count).toBe(2);
  });

  it('ignores an unparseable filter instead of erroring', async () => {
    const res = await request(app).get('/api/charging/stations?bbox=broken&min_power_kw=abc');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(3);
  });
});

describe('GET /api/charging/meta', () => {
  it('reports totals and which providers are connected', async () => {
    await seed([station({})]);

    const res = await request(app).get('/api/charging/meta');

    expect(res.status).toBe(200);
    expect(res.body.totalStations).toBe(1);
    expect(res.body.providers.configured).toBeGreaterThan(0);
    expect(res.body.coverageNote).not.toMatch(/all charging stations/i);
  });

  it('counts only stations that can actually be placed on a map', async () => {
    await seed([
      station({ externalId: 'A' }),
      // Distinct name so this is a separate station rather than a duplicate.
      station({ externalId: 'B', name: 'Nameless Depot', latitude: null, longitude: null }),
    ]);

    const res = await request(app).get('/api/charging/meta');

    expect(res.body.totalStations).toBe(2);
    expect(res.body.mappedStations).toBe(1);
  });

  it('omits the map entirely when no token is configured', async () => {
    config.charging.map.mapboxToken = '';

    const res = await request(app).get('/api/charging/meta');

    expect(res.body.map).toBeNull();
    expect(JSON.stringify(res.body)).not.toContain('mapboxToken');
  });

  it('exposes the map token and centre when configured', async () => {
    config.charging.map.mapboxToken = 'pk.test-token';

    const res = await request(app).get('/api/charging/meta');

    expect(res.body.map).toMatchObject({
      token: 'pk.test-token',
      style: 'mapbox://styles/mapbox/dark-v11',
    });
    expect(Array.isArray(res.body.map.center)).toBe(true);
    config.charging.map.mapboxToken = '';
  });
});

describe('admin charging endpoints', () => {
  it('rejects the health view without a session', async () => {
    const res = await request(app).get('/api/charging/health');
    expect(res.status).toBe(401);
  });

  it('rejects a manual sync without a session', async () => {
    const res = await request(app).post('/api/charging/sync');
    expect(res.status).toBe(401);
  });

  it('exposes provider health and recent runs to an admin', async () => {
    await seed([station({})]);

    const agent = request.agent(app);
    const login = await agent.post('/api/admin/login').send({ password: 'testpass' });
    expect(login.status).toBe(200);

    const res = await agent.get('/api/charging/health');

    expect(res.status).toBe(200);
    expect(res.body.totalStations).toBe(1);
    expect(res.body.providers.map((p: { providerKey: string }) => p.providerKey)).toContain('apinet');
    expect(res.body.recentRuns[0]).toMatchObject({ provider: 'apinet', status: 'success' });
  });

  it('runs a manual sync on request', async () => {
    __registerProvider(apiAdapter([station({ externalId: 'M-1' })]));

    const agent = request.agent(app);
    await agent.post('/api/admin/login').send({ password: 'testpass' });

    const res = await agent.post('/api/charging/sync').send({ provider: 'apinet' });

    expect(res.status).toBe(200);
    expect(res.body.results[0]).toMatchObject({ providerKey: 'apinet', imported: 1 });
  });

  it('rejects an unknown provider with a 400 and lists known keys', async () => {
    const agent = request.agent(app);
    await agent.post('/api/admin/login').send({ password: 'testpass' });

    const res = await agent.post('/api/charging/sync').send({ provider: 'does-not-exist' });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('does-not-exist');
    expect(res.body.knownProviders).toContain('openchargemap');
  });
});
