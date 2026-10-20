import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { db } from '../db/connection';
import { createApp } from '../app';
import { discoveredVehicles, discoverySources } from '../db/discovery';
import { assembleCandidate } from '../services/discovery/normalize';
import { registerSources } from '../services/discovery/sync';
import { __registerProvider, __unregisterProvider } from '../services/discovery/providers';
import {
  buildSearchUrl,
  candidateMatchesQuery,
  candidateToSearchItem,
  effectiveSearchMode,
  normalizeSearchQuery,
} from '../services/discovery/providers/shared';
import type { DiscoveredCandidate, DiscoverySearchQuery, DiscoverySourceAdapter } from '../services/discovery/types';

/**
 * Search & Import.
 *
 * The rules this file pins down:
 *  - a source is reported honestly: live only with verification evidence,
 *    otherwise "filtering these exact pages", otherwise skipped with a reason;
 *  - the BEV-only default holds in search exactly as it does in a run;
 *  - import re-reads the listing server-side and creates a draft — never a
 *    price, never a published car;
 *  - a URL whose host the source does not own is refused.
 *
 * The two adapters here never touch the network: they answer from a list.
 */

const FILTER_KEY = 'search-test';
const LIVE_KEY = 'search-live';

let app: Express;

interface AdapterState {
  pending: DiscoveredCandidate[];
  fetchCount: number;
  lastUrl: string | null;
}

const filterState: AdapterState = { pending: [], fetchCount: 0, lastUrl: null };
const liveState: AdapterState = { pending: [], fetchCount: 0, lastUrl: null };

function makeCandidate(
  overrides: Partial<Parameters<typeof assembleCandidate>[0]> = {}
): DiscoveredCandidate {
  const { candidate } = assembleCandidate({
    sourceKey: FILTER_KEY,
    make: 'BYD',
    model: 'Yuan Plus',
    variant: 'Flagship',
    modelYear: 2023,
    body: 'Pure electric SUV',
    title: '2023 BYD Yuan Plus Flagship',
    bodyStyle: 'SUV',
    battery: '60.5 kWh',
    range: '430km',
    priceText: '150000 CNY',
    ...overrides,
  } as Parameters<typeof assembleCandidate>[0]);
  return candidate;
}

/** Shared search body; `mode` is resolved the same way a real adapter would. */
function searchFromState(
  state: AdapterState,
  adapter: DiscoverySourceAdapter,
  query: DiscoverySearchQuery,
  config: Record<string, unknown>
): {
  items: ReturnType<typeof candidateToSearchItem>[];
  errors: never[];
  httpRequests: number;
  scanned: number;
  pagesRead: string[];
  note: string | null;
} {
  state.fetchCount += 1;
  const mode = effectiveSearchMode(adapter.search, config);
  const url = mode === 'live' ? buildSearchUrl(String(config.searchUrlTemplate ?? ''), query.q) : null;
  state.lastUrl = url ?? 'https://search.test.example/inventory';

  const normalized = normalizeSearchQuery(query);
  const items = state.pending
    .filter((candidate) => candidateMatchesQuery(candidate, normalized))
    .slice(0, query.limit ?? 30)
    .map((candidate) => candidateToSearchItem(candidate, mode === 'live' ? 'live' : 'filter', adapter.displayName));

  return {
    items,
    errors: [],
    httpRequests: 1,
    scanned: state.pending.length,
    pagesRead: [state.lastUrl],
    note: items.length ? null : 'No listing matched this query.',
  };
}

const filterAdapter: DiscoverySourceAdapter = {
  key: FILTER_KEY,
  displayName: 'Test Filter Source',
  kind: 'dealer',
  tier: 'tier2',
  baseUrl: 'https://search.test.example',
  language: 'en',
  country: 'RW',
  accessMode: 'public-structured',
  robotsPolicy: 'respect',
  accessNote: 'Deterministic filter adapter. Never makes a network request.',
  licenseNote: null,
  search: {
    mode: 'filter',
    verifiedOn: null,
    verificationNote: 'Filtering the configured dealer pages for this source.',
  },
  isConfigured: () => true,
  async fetchSnapshot() {
    return { candidates: filterState.pending, errors: [], httpRequests: 0, skipped: 0 };
  },
  async searchVehicles(query, options) {
    return searchFromState(filterState, filterAdapter, query, options.config);
  },
  async fetchUrls(urls) {
    return {
      candidates: filterState.pending.filter((candidate) => urls.includes(candidate.sourceUrl)),
      errors: [],
      httpRequests: 1,
      skipped: 0,
    };
  },
};

const liveAdapter: DiscoverySourceAdapter = {
  key: LIVE_KEY,
  displayName: 'Test Live Source',
  kind: 'directory',
  tier: 'tier1',
  baseUrl: 'https://live.test.example',
  language: 'en',
  country: 'RW',
  accessMode: 'public-structured',
  robotsPolicy: 'respect',
  accessNote: 'Deterministic live adapter. Never makes a network request.',
  licenseNote: null,
  search: {
    mode: 'live',
    verifiedOn: '2026-10-18',
    verificationNote: 'Verified against https://live.test.example/api/search on 2026-10-18.',
  },
  isConfigured: () => true,
  async fetchSnapshot() {
    return { candidates: liveState.pending, errors: [], httpRequests: 0, skipped: 0 };
  },
  async searchVehicles(query, options) {
    return searchFromState(liveState, liveAdapter, query, options.config);
  },
  async fetchUrls() {
    return { candidates: liveState.pending, errors: [], httpRequests: 1, skipped: 0 };
  },
};

async function setupSources(): Promise<void> {
  __registerProvider(filterAdapter);
  __registerProvider(liveAdapter);
  await registerSources();
  await discoverySources.setEnabled(FILTER_KEY, true);
  await discoverySources.setEnabled(LIVE_KEY, true);
  await discoverySources.updateConfig(FILTER_KEY, { urls: ['https://search.test.example/inventory'] });
  await discoverySources.updateConfig(LIVE_KEY, {
    searchUrlTemplate: 'https://live.test.example/api/search?q={query}',
  });
}

async function resetTables(): Promise<void> {
  for (const table of [
    'discovery_decisions',
    'discovery_source_links',
    'discovery_errors',
    'discovery_runs',
    'discovered_vehicles',
    'discovery_sources',
    'cars',
    'rate_limits',
  ]) {
    await db.exec(`DELETE FROM ${table}`);
  }
  filterState.pending = [];
  filterState.fetchCount = 0;
  filterState.lastUrl = null;
  liveState.pending = [];
  liveState.fetchCount = 0;
  liveState.lastUrl = null;
}

async function login() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

function reportFor(body: { sources: Array<{ sourceKey: string }> }, key: string) {
  return body.sources.find((s) => s.sourceKey === key) as unknown as {
    mode: string;
    searched: boolean;
    skippedReason: string | null;
    pagesRead: string[];
    verifiedOn: string | null;
  };
}

beforeAll(() => {
  app = createApp();
});

beforeEach(async () => {
  await resetTables();
  await setupSources();
});

afterAll(() => {
  __unregisterProvider(FILTER_KEY);
  __unregisterProvider(LIVE_KEY);
});

describe('authentication', () => {
  it('refuses search and import to an anonymous caller', async () => {
    await request(app).get('/api/discovery/search').expect(401);
    await request(app)
      .post('/api/discovery/search/import')
      .send({ items: [{ sourceKey: FILTER_KEY, sourceUrl: 'https://search.test.example/vehicle/1' }] })
      .expect(401);
  });
});

describe('source provenance', () => {
  it('describes each source without reading it', async () => {
    const agent = await login();
    const res = await agent.get(`/api/discovery/search?meta=1&sources=${FILTER_KEY},${LIVE_KEY}`).expect(200);

    expect(reportFor(res.body, FILTER_KEY)).toMatchObject({
      mode: 'filter',
      searched: false,
      skippedReason: null,
    });
    expect(reportFor(res.body, LIVE_KEY)).toMatchObject({
      mode: 'live',
      searched: false,
      skippedReason: null,
      verifiedOn: '2026-10-18',
    });
    expect(filterState.fetchCount).toBe(0);
    expect(liveState.fetchCount).toBe(0);
  });

  it('reports a disabled source as skipped, and never reads it', async () => {
    await discoverySources.setEnabled(FILTER_KEY, false);
    const agent = await login();
    const res = await agent.get('/api/discovery/search?meta=1').expect(200);

    const report = reportFor(res.body, FILTER_KEY);
    expect(report.searched).toBe(false);
    expect(String(report.skippedReason)).toMatch(/disabled/i);
    expect(filterState.fetchCount).toBe(0);
  });
});

describe('filtered search', () => {
  it('labels results as filtering and lists the pages read', async () => {
    filterState.pending = [makeCandidate({ sourceUrl: 'https://search.test.example/vehicle/1' })];
    const agent = await login();
    const res = await agent.get(`/api/discovery/search?sources=${FILTER_KEY}&q=BYD`).expect(200);

    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({ origin: 'filter', powertrainType: 'BEV' });
    expect(res.body.items[0].sourceUrl).toBe('https://search.test.example/vehicle/1');
    expect(res.body.items[0].alreadyImported).toBe(false);

    const report = reportFor(res.body, FILTER_KEY);
    expect(report.searched).toBe(true);
    expect(report.mode).toBe('filter');
    expect(report.pagesRead).toContain('https://search.test.example/inventory');
    expect(res.body.counts.filtered).toBeGreaterThanOrEqual(1);
  });

  it('keeps the BEV-only default until \"all powertrains\" is asked for', async () => {
    filterState.pending = [
      makeCandidate({ sourceUrl: 'https://search.test.example/vehicle/bev' }),
      makeCandidate({
        model: 'Song Plus',
        title: '2023 BYD Song Plus DM-i',
        body: 'Plug-in hybrid SUV',
        powertrainText: '插电混动 PHEV',
        sourceUrl: 'https://search.test.example/vehicle/hybrid',
      }),
    ];
    const agent = await login();

    const bevOnly = await agent.get(`/api/discovery/search?sources=${FILTER_KEY}`).expect(200);
    expect(bevOnly.body.items).toHaveLength(1);
    expect(bevOnly.body.items[0].powertrainType).toBe('BEV');
    expect(bevOnly.body.query.powertrains).toEqual(['BEV']);

    const everything = await agent
      .get(`/api/discovery/search?sources=${FILTER_KEY}&allPowertrains=true`)
      .expect(200);
    expect(everything.body.items).toHaveLength(2);
    expect(everything.body.query.powertrains).toEqual([]);
  });
});

describe('live search', () => {
  it('uses the verified query URL and labels results live', async () => {
    liveState.pending = [
      makeCandidate({
        make: 'Chery',
        model: 'eQ7',
        title: '2024 Chery eQ7',
        body: 'Pure electric SUV',
        sourceUrl: 'https://live.test.example/v/9',
      }),
    ];
    const agent = await login();
    const res = await agent.get(`/api/discovery/search?sources=${LIVE_KEY}&q=Chery`).expect(200);

    const report = reportFor(res.body, LIVE_KEY);
    expect(report.mode).toBe('live');
    expect(report.searched).toBe(true);
    expect(report.pagesRead[0]).toContain('q=Chery');
    expect(res.body.items[0].origin).toBe('live');
    expect(res.body.counts.live).toBeGreaterThanOrEqual(1);
  });
});

describe('import', () => {
  it('creates a draft from a re-read listing, with no price and no publication', async () => {
    filterState.pending = [makeCandidate({ sourceUrl: 'https://search.test.example/vehicle/1' })];
    const agent = await login();
    const res = await agent
      .post('/api/discovery/search/import')
      .send({ items: [{ sourceKey: FILTER_KEY, sourceUrl: 'https://search.test.example/vehicle/1' }] })
      .expect(200);

    expect(res.body.summary.imported).toBe(1);
    expect(res.body.results[0]).toMatchObject({
      sourceKey: FILTER_KEY,
      sourceUrl: 'https://search.test.example/vehicle/1',
      outcome: 'imported',
    });
    expect(res.body.results[0].vehicleId).toBeTruthy();

    const rows = await discoveredVehicles.all();
    expect(rows).toHaveLength(1);
    expect(rows[0].retail_price_rwf).toBeNull();
    expect(rows[0].published_car_id).toBeNull();
    expect(rows[0].powertrain_type).toBe('BEV');

    // The public inventory must not contain it.
    const cars = await request(app).get('/api/cars');
    expect(cars.body.cars ?? cars.body).toHaveLength(0);
  });

  it('refuses a URL whose host the source does not own', async () => {
    const agent = await login();
    const res = await agent
      .post('/api/discovery/search/import')
      .send({ items: [{ sourceKey: FILTER_KEY, sourceUrl: 'https://evil.example/vehicle/1' }] })
      .expect(200);

    expect(res.body.results[0].outcome).toBe('refused');
    expect(String(res.body.results[0].message)).toMatch(/not configured/i);
    expect(await discoveredVehicles.all()).toHaveLength(0);
  });

  it('refuses a disabled source', async () => {
    await discoverySources.setEnabled(FILTER_KEY, false);
    filterState.pending = [makeCandidate({ sourceUrl: 'https://search.test.example/vehicle/1' })];
    const agent = await login();
    const res = await agent
      .post('/api/discovery/search/import')
      .send({ items: [{ sourceKey: FILTER_KEY, sourceUrl: 'https://search.test.example/vehicle/1' }] })
      .expect(200);

    expect(res.body.results[0].outcome).toBe('refused');
    expect(String(res.body.results[0].message)).toMatch(/disabled/i);
    expect(await discoveredVehicles.all()).toHaveLength(0);
  });

  it('refuses a listing whose powertrain is not eligible, without a draft', async () => {
    filterState.pending = [
      makeCandidate({
        sourceUrl: 'https://search.test.example/vehicle/hybrid',
        model: 'Song Plus',
        title: '2023 BYD Song Plus DM-i',
        body: 'Plug-in hybrid SUV',
        powertrainText: '插电混动 PHEV',
      }),
    ];
    const agent = await login();
    const res = await agent
      .post('/api/discovery/search/import')
      .send({ items: [{ sourceKey: FILTER_KEY, sourceUrl: 'https://search.test.example/vehicle/hybrid' }] })
      .expect(200);

    expect(res.body.results[0].outcome).toBe('ineligible');
    expect(await discoveredVehicles.all()).toHaveLength(0);
  });

  it('marks an already-imported listing so it is not pulled in twice', async () => {
    filterState.pending = [makeCandidate({ sourceUrl: 'https://search.test.example/vehicle/1' })];
    const agent = await login();
    await agent
      .post('/api/discovery/search/import')
      .send({ items: [{ sourceKey: FILTER_KEY, sourceUrl: 'https://search.test.example/vehicle/1' }] })
      .expect(200);

    const again = await agent.get(`/api/discovery/search?sources=${FILTER_KEY}`).expect(200);
    expect(again.body.items[0].alreadyImported).toBe(true);
    expect(again.body.counts.importable).toBe(0);
  });

  it('rejects an empty selection', async () => {
    const agent = await login();
    await agent.post('/api/discovery/search/import').send({ items: [] }).expect(400);
  });

  it('rejects an over-limit selection', async () => {
    const agent = await login();
    const items = Array.from({ length: 26 }, (_, i) => ({
      sourceKey: FILTER_KEY,
      sourceUrl: `https://search.test.example/vehicle/${i}`,
    }));
    await agent.post('/api/discovery/search/import').send({ items }).expect(400);
  });
});
