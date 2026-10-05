import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { config } from '../config';
import { ocpiAdapter } from '../services/charging/providers/ocpi';
import {
  __clearReferenceCache,
  openChargeMapAdapter,
} from '../services/charging/providers/openchargemap';
import { kabisaAdapter } from '../services/charging/providers/kabisa';

/**
 * Provider adapters are exercised against a mocked transport so the parsing,
 * pagination and refusal-to-guess rules are covered without hitting a live
 * network or needing real credentials.
 */

interface MockResponse {
  status?: number;
  body?: unknown;
}

type Route = (url: URL) => MockResponse | undefined;

let calls: URL[] = [];
let headers: Array<Record<string, string>> = [];
let route: Route;

function installFetchMock(): void {
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    headers.push((init?.headers ?? {}) as Record<string, string>);

    const result = route(url) ?? { status: 404, body: { error: `no route for ${url.pathname}` } };
    const status = result.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (result.body === undefined ? '' : JSON.stringify(result.body)),
    } as unknown as Response;
  }) as typeof fetch;
}

beforeEach(() => {
  calls = [];
  headers = [];
  route = () => undefined;
  installFetchMock();
  __clearReferenceCache();

  // Keep retry backoff out of the way of the test clock.
  config.charging.maxRetries = 1;
  config.charging.retryBaseMs = 1;
});

afterEach(() => {
  config.charging.ocpi.baseUrl = '';
  config.charging.ocpi.partyId = '';
  config.charging.ocpi.authorizationToken = '';
  config.charging.openchargemap.apiKey = '';
  config.charging.maxRetries = 3;
  config.charging.retryBaseMs = 800;
});

function configureOcpi(): void {
  config.charging.ocpi.baseUrl = 'https://ocpi.test/ocpi';
  config.charging.ocpi.partyId = 'DERRICK';
  config.charging.ocpi.authorizationToken = 'super-secret-token';
}

const ocpiLocation = {
  id: 'LOC-1',
  name: 'Kigali Hub',
  address: 'KN 1 St',
  city: 'Kigali',
  country: 'RW',
  coordinates: { latitude: -1.9441, longitude: 30.0619 },
  operator: { name: 'Partner Networks' },
  last_updated: '2026-01-01T10:00:00Z',
  evses: [
    {
      id: 'E-1',
      status: 'AVAILABLE',
      last_updated: '2026-01-01T10:00:00Z',
      connectors: [
        {
          id: 'C-1',
          standard: 'IEC_62196_T3',
          format: 'SOCKET',
          power_type: 'DC',
          max_power: 60,
          status: 'AVAILABLE',
          last_updated: '2026-01-01T10:00:00Z',
        },
      ],
    },
  ],
};

describe('OCPI adapter', () => {
  it('reports itself unconfigured until credentials are present', () => {
    expect(ocpiAdapter.isConfigured()).toBe(false);
    configureOcpi();
    expect(ocpiAdapter.isConfigured()).toBe(true);
  });

  it('authenticates with the OCPI AuthorizationToken header', async () => {
    configureOcpi();
    route = (url) => {
      if (url.pathname.endsWith('/endpoints')) return { body: [{ module: 'locations', url: 'x' }] };
      if (url.pathname.endsWith('/locations')) return { body: [ocpiLocation] };
      return undefined;
    };

    await ocpiAdapter.fetchSnapshot(null);

    const locationsCall = headers.findIndex((h) => String(h.authorization).length > 0);
    expect(locationsCall).toBeGreaterThanOrEqual(0);
    expect(headers[locationsCall].authorization).toBe('super-secret-token');
  });

  it('discovers modules instead of assuming them', async () => {
    configureOcpi();
    route = (url) => {
      if (url.pathname.endsWith('/endpoints')) return { body: [{ module: 'locations' }] };
      if (url.pathname.endsWith('/locations')) return { body: [ocpiLocation] };
      return undefined;
    };

    const snapshot = await ocpiAdapter.fetchSnapshot(null);

    // Tariffs were not advertised, so the adapter must not ask for them.
    expect(calls.some((url) => url.pathname.endsWith('/tariffs'))).toBe(false);
    expect(snapshot.stations).toHaveLength(1);
  });

  it('normalizes a location, its EVSE, connector and live status', async () => {
    configureOcpi();
    route = (url) => {
      if (url.pathname.endsWith('/endpoints')) return { body: [{ module: 'locations' }] };
      if (url.pathname.endsWith('/locations')) return { body: [ocpiLocation] };
      return undefined;
    };

    const [station] = (await ocpiAdapter.fetchSnapshot(null)).stations;

    expect(station).toMatchObject({
      externalId: 'LOC-1',
      name: 'Kigali Hub',
      operator: 'Partner Networks',
      city: 'Kigali',
      country: 'RW',
      latitude: -1.9441,
      longitude: 30.0619,
      status: 'AVAILABLE',
      statusKnown: true,
      // OCPI statuses arrive with the Locations pull, so they are genuinely live.
      statusLive: true,
    });

    const connector = station.evses[0].connectors[0];
    expect(connector.connectorType).toBe('CCS2');
    expect(connector.powerType).toBe('DC');
    expect(connector.maxPowerKw).toBe(60);
  });

  it('keeps paging until a short page comes back', async () => {
    configureOcpi();
    const fullPage = Array.from({ length: 100 }, (_, index) => ({
      ...ocpiLocation,
      id: `LOC-${index}`,
    }));

    route = (url) => {
      if (url.pathname.endsWith('/endpoints')) return { body: [{ module: 'locations' }] };
      if (url.pathname.endsWith('/locations')) {
        const offset = Number(url.searchParams.get('offset') ?? 0);
        if (offset === 0) return { body: fullPage };
        if (offset === 100) return { body: [ocpiLocation] };
        return { body: [] };
      }
      return undefined;
    };

    const snapshot = await ocpiAdapter.fetchSnapshot(null);

    expect(snapshot.stations).toHaveLength(101);
    expect(
      calls.filter((url) => url.pathname.endsWith('/locations')).map((url) => url.searchParams.get('offset'))
    ).toEqual(['0', '100']);
  });

  it('skips a location with no id and unusable coordinates', async () => {
    configureOcpi();
    route = (url) => {
      if (url.pathname.endsWith('/endpoints')) return { body: [{ module: 'locations' }] };
      if (url.pathname.endsWith('/locations')) {
        return {
          body: [
            { ...ocpiLocation, id: null, coordinates: { latitude: 0, longitude: 0 } },
          ],
        };
      }
      return undefined;
    };

    const snapshot = await ocpiAdapter.fetchSnapshot(null);

    expect(snapshot.stations).toHaveLength(0);
    expect(snapshot.skipped).toHaveLength(1);
    expect(snapshot.skipped[0].reason).toMatch(/coordinates/i);
  });

  it('falls back to the configured modules when /endpoints is unavailable', async () => {
    configureOcpi();
    route = (url) => {
      if (url.pathname.endsWith('/endpoints')) return { status: 404, body: {} };
      if (url.pathname.endsWith('/locations')) return { body: [ocpiLocation] };
      if (url.pathname.endsWith('/tariffs')) return { body: [] };
      return undefined;
    };

    const snapshot = await ocpiAdapter.fetchSnapshot(null);

    expect(snapshot.stations).toHaveLength(1);
  });

  it('maps advertised tariffs onto a price per kWh', async () => {
    configureOcpi();
    route = (url) => {
      if (url.pathname.endsWith('/endpoints')) {
        return { body: [{ module: 'locations' }, { module: 'tariffs' }] };
      }
      if (url.pathname.endsWith('/locations')) return { body: [ocpiLocation] };
      if (url.pathname.endsWith('/tariffs')) {
        return {
          body: [
            {
              id: 'T-1',
              type: 'AD_HOC_PAYMENT',
              currency: 'rwf',
              price_components: [{ type: 'ENERGY', price: 320, unit: 'PER_KWH' }],
            },
          ],
        };
      }
      return undefined;
    };

    const [station] = (await ocpiAdapter.fetchSnapshot(null)).stations;

    expect(station.tariffs[0]).toMatchObject({
      externalId: 'T-1',
      currency: 'RWF',
      pricePerKwh: 320,
    });
  });

  it('retries a transient server error and succeeds', async () => {
    configureOcpi();
    let locationAttempts = 0;

    route = (url) => {
      if (url.pathname.endsWith('/endpoints')) return { body: [{ module: 'locations' }] };
      if (url.pathname.endsWith('/locations')) {
        locationAttempts += 1;
        if (locationAttempts === 1) return { status: 503, body: { error: 'busy' } };
        return { body: [ocpiLocation] };
      }
      return undefined;
    };

    const snapshot = await ocpiAdapter.fetchSnapshot(null);

    expect(locationAttempts).toBe(2);
    expect(snapshot.stations).toHaveLength(1);
  });

  it('throws once retries are exhausted so the run is recorded as failed', async () => {
    configureOcpi();
    route = (url) => {
      if (url.pathname.endsWith('/endpoints')) return { body: [{ module: 'locations' }] };
      return { status: 500, body: { error: 'boom' } };
    };

    await expect(ocpiAdapter.fetchSnapshot(null)).rejects.toThrow(/500/);
  });

  it('documents the credentials a partner must supply', () => {
    expect(ocpiAdapter.accessNote).toMatch(/CHARGING_OCPI_BASE_URL/);
    expect(ocpiAdapter.accessNote).toMatch(/partner/i);
  });
});

const ocmReferenceData = [
  { Name: 'ConnectionTypes', Items: [{ ID: 1, Title: 'Type 2' }, { ID: 2, Title: 'CCS' }] },
  { Name: 'CurrentTypes', Items: [{ ID: 1, Title: 'AC' }, { ID: 2, Title: 'DC' }] },
  {
    Name: 'StatusTypes',
    Items: [
      { ID: 1, Title: 'Operational', IsOperational: true },
      { ID: 6, Title: 'Not Operational', IsOperational: false },
    ],
  },
  { Name: 'UsageTypes', Items: [{ ID: 1, Title: 'Public' }] },
  { Name: 'Operators', Items: [{ ID: 9, Title: 'Kigali Networks' }] },
  {
    Name: 'DataProviders',
    Items: [{ ID: 3, Title: 'Rwanda CPoC', License: 'CC BY-SA 4.0', LicenseURL: 'https://lic.test' }],
  },
];

const ocmPoi = {
  ID: 4242,
  DataProviderId: 3,
  OperatorId: 9,
  UsageTypeId: 1,
  StatusTypeId: 1,
  AddressInfo: {
    Title: 'Kigali Riverside',
    AddressLine1: 'KG 5 Rd',
    Town: 'Kigali',
    Postcode: '00100',
    Latitude: -1.9497,
    Longitude: 30.0588,
  },
  Connections: [
    { ID: 77, ConnectionTypeID: 2, CurrentTypeID: 2, PowerKW: 50, Quantity: 4, StatusTypeID: 1 },
  ],
  DateLastVerified: '2025-11-02T00:00:00Z',
};

function configureOcm(): void {
  config.charging.openchargemap.apiKey = 'ocm-test-key';
}

describe('Open Charge Map adapter', () => {
  it('requires an API key', () => {
    expect(openChargeMapAdapter.isConfigured()).toBe(false);
    configureOcm();
    expect(openChargeMapAdapter.isConfigured()).toBe(true);
  });

  it('asks for open data and resolves ids through reference data', async () => {
    configureOcm();
    route = (url) => {
      if (url.pathname.endsWith('/referencedata')) return { body: ocmReferenceData };
      if (url.pathname.endsWith('/poi')) return { body: [ocmPoi] };
      return undefined;
    };

    await openChargeMapAdapter.fetchSnapshot(null);

    const poiCall = calls.find((url) => url.pathname.endsWith('/poi')) as URL;
    expect(poiCall.searchParams.get('opendata')).toBe('true');
    expect(poiCall.searchParams.get('countrycode')).toBe('RW');
    expect(poiCall.searchParams.get('compact')).toBe('true');
    expect(headers.some((h) => h['X-API-Key'] === 'ocm-test-key')).toBe(true);
  });

  it('resolves operator, licence and connector details', async () => {
    configureOcm();
    route = (url) => {
      if (url.pathname.endsWith('/referencedata')) return { body: ocmReferenceData };
      if (url.pathname.endsWith('/poi')) return { body: [ocmPoi] };
      return undefined;
    };

    const [station] = (await openChargeMapAdapter.fetchSnapshot(null)).stations;

    expect(station).toMatchObject({
      externalId: '4242',
      name: 'Kigali Riverside',
      operator: 'Kigali Networks',
      city: 'Kigali',
      accessType: 'public',
      sourceLicense: 'CC BY-SA 4.0',
      sourceAttribution: 'Rwanda CPoC',
    });

    const connector = station.evses[0].connectors[0];
    expect(connector.connectorType).toBe('CCS2');
    expect(connector.powerType).toBe('DC');
    // A connector row can represent several physical plugs.
    expect(connector.quantity).toBe(4);
  });

  it('never presents community data as live availability', async () => {
    configureOcm();
    route = (url) => {
      if (url.pathname.endsWith('/referencedata')) return { body: ocmReferenceData };
      if (url.pathname.endsWith('/poi')) return { body: [ocmPoi] };
      return undefined;
    };

    const [station] = (await openChargeMapAdapter.fetchSnapshot(null)).stations;

    expect(station.statusKnown).toBe(true);
    // The whole point: a verification date is not a live feed.
    expect(station.statusLive).toBe(false);
    expect(station.statusUpdatedAt).toBe('2025-11-02T00:00:00Z');
  });

  it('maps a non-operational site to out of order', async () => {
    configureOcm();
    route = (url) => {
      if (url.pathname.endsWith('/referencedata')) return { body: ocmReferenceData };
      if (url.pathname.endsWith('/poi')) {
        return { body: [{ ...ocmPoi, StatusTypeId: 6 }] };
      }
      return undefined;
    };

    const [station] = (await openChargeMapAdapter.fetchSnapshot(null)).stations;
    expect(station.status).toBe('OUT_OF_ORDER');
  });

  it('passes the incremental cursor to the provider', async () => {
    configureOcm();
    route = (url) => {
      if (url.pathname.endsWith('/referencedata')) return { body: ocmReferenceData };
      if (url.pathname.endsWith('/poi')) return { body: [] };
      return undefined;
    };

    await openChargeMapAdapter.fetchSnapshot('2026-01-01T00:00:00Z');

    const poiCall = calls.find((url) => url.pathname.endsWith('/poi')) as URL;
    expect(poiCall.searchParams.get('modifiedsince')).toBe('2026-01-01T00:00:00Z');
  });
});

describe('Kabisa adapter', () => {
  it('stays inert without authorized credentials', () => {
    expect(kabisaAdapter.isConfigured()).toBe(false);
  });

  it('refuses to guess and never scrapes a public website', async () => {
    // Reporting "0 stations" would look like a successful sync of an empty
    // country, so it fails loudly and makes no request at all.
    await expect(kabisaAdapter.fetchSnapshot(null)).rejects.toThrow(/authorized agreement/i);
    expect(calls).toHaveLength(0);
  });

  it('states what access has to be requested', () => {
    expect(kabisaAdapter.accessNote).toMatch(/OCPI/i);
    expect(kabisaAdapter.accessNote.length).toBeGreaterThan(40);
  });
});
