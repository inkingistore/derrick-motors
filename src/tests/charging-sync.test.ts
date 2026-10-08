import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { db } from '../db/connection';
import { chargingClaims, chargingStations, chargingSyncRuns } from '../db/charging';
import { __registerProvider, __unregisterProvider } from '../services/charging/providers';
import { __resetSyncState, syncProvider } from '../services/charging/sync';
import type {
  ChargingProviderAdapter,
  NormalizedConnector,
  NormalizedStation,
  ProviderSnapshot,
} from '../services/charging/types';

function connector(
  overrides: Partial<NormalizedConnector> = {}
): NormalizedConnector {
  return {
    externalId: 'C-1',
    evseExternalId: 'E-1',
    connectorType: 'CCS2',
    format: 'DC',
    powerType: 'DC',
    maxPowerKw: 60,
    nominalVoltageV: 400,
    nominalCurrentA: 150,
    quantity: 1,
    status: 'UNKNOWN',
    statusKnown: false,
    statusUpdatedAt: null,
    tariffIds: [],
    ...overrides,
  };
}

function station(overrides: Partial<NormalizedStation> = {}): NormalizedStation {
  return {
    providerKey: 'testnet',
    externalId: 'S-1',
    name: 'Kigali Test Hub',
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
        connectors: [connector()],
      },
    ],
    tariffs: [],
    status: 'UNKNOWN',
    statusKnown: false,
    statusLive: false,
    statusUpdatedAt: null,
    lastUpdated: '2026-01-01T00:00:00Z',
    sourceUrl: 'https://example.test/S-1',
    sourceLicense: null,
    sourceAttribution: 'testnet',
    raw: null,
    ...overrides,
  };
}

interface FakeOptions {
  configured?: boolean;
  /** Returned in order; the last entry repeats once exhausted. */
  snapshots?: ProviderSnapshot[];
  /** Number of leading calls that throw before succeeding. */
  failures?: number;
}

const registered: string[] = [];

function fakeProvider(key: string, options: FakeOptions = {}): ChargingProviderAdapter {
  let call = 0;
  return {
    key,
    displayName: `Fake ${key}`,
    kind: 'rest',
    accessNote: 'test',
    isConfigured: () => options.configured !== false,
    async fetchSnapshot(): Promise<ProviderSnapshot> {
      const index = call;
      call += 1;
      if (options.failures && index < options.failures) {
        throw new Error(`simulated provider outage #${index + 1}`);
      }
      const snapshots = options.snapshots ?? [{ stations: [], skipped: [], httpRequests: 1 }];
      return snapshots[Math.min(index, snapshots.length - 1)];
    },
  };
}

function useFake(key: string, options: FakeOptions = {}): ChargingProviderAdapter {
  const adapter = fakeProvider(key, options);
  __registerProvider(adapter);
  registered.push(key);
  return adapter;
}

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

beforeEach(async () => {
  await resetTables();
  __resetSyncState();
});

afterEach(() => {
  while (registered.length) __unregisterProvider(registered.pop() as string);
  __resetSyncState();
});

describe('initial import', () => {
  it('stores a normalized station and its connector', async () => {
    useFake('testnet', {
      snapshots: [{ stations: [station()], skipped: [], httpRequests: 2 }],
    });

    const result = await syncProvider('testnet');

    expect(result.status).toBe('success');
    expect(result.imported).toBe(1);

    const stored = await chargingStations.list();
    expect(stored).toHaveLength(1);
    expect(stored[0].name).toBe('Kigali Test Hub');
    expect(stored[0].provider_key).toBe('testnet');
    expect(stored[0].external_id).toBe('S-1');
    expect(stored[0].max_power_kw).toBe(60);
    expect(stored[0].has_dc).toBe(1);
    expect(stored[0].has_ac).toBe(0);
    expect(stored[0].connector_types).toBe('CCS2');
  });
});

describe('updating an existing station', () => {
  it('updates in place instead of creating a duplicate', async () => {
    useFake('testnet', {
      snapshots: [
        { stations: [station()], skipped: [], httpRequests: 1 },
        {
          stations: [
            station({
              name: 'Kigali Test Hub (renamed)',
              evses: [
                {
                  externalId: 'E-1',
                  name: null,
                  status: 'UNKNOWN',
                  statusKnown: false,
                  statusUpdatedAt: null,
                  connectors: [connector({ maxPowerKw: 120 })],
                },
              ],
            }),
          ],
          skipped: [],
          httpRequests: 1,
        },
      ],
    });

    await syncProvider('testnet');
    const result = await syncProvider('testnet');

    expect(result.updated).toBe(1);
    expect(result.imported).toBe(0);
    expect(await chargingStations.list()).toHaveLength(1);
    expect((await chargingStations.list())[0].name).toBe('Kigali Test Hub (renamed)');
    expect((await chargingStations.list())[0].max_power_kw).toBe(120);
  });

  it('does not erase a known status when a later sync omits it', async () => {
    useFake('testnet', {
      snapshots: [
        {
          stations: [
            station({
              status: 'AVAILABLE',
              statusKnown: true,
              statusLive: true,
              statusUpdatedAt: '2026-01-01T10:00:00Z',
            }),
          ],
          skipped: [],
          httpRequests: 1,
        },
        {
          stations: [station({ status: 'UNKNOWN', statusKnown: false, statusLive: false })],
          skipped: [],
          httpRequests: 1,
        },
      ],
    });

    await syncProvider('testnet');
    await syncProvider('testnet');

    const stored = (await chargingStations.list())[0];
    expect(stored.status_known).toBe(1);
    expect(stored.status_code).toBe('AVAILABLE');
  });

  it('writes back a status that changed between two live syncs', async () => {
    useFake('testnet', {
      snapshots: [
        {
          stations: [
            station({
              status: 'AVAILABLE',
              statusKnown: true,
              statusLive: true,
              statusUpdatedAt: '2026-01-01T10:00:00Z',
            }),
          ],
          skipped: [],
          httpRequests: 1,
        },
        {
          stations: [
            station({
              status: 'CHARGING',
              statusKnown: true,
              statusLive: true,
              statusUpdatedAt: '2026-01-01T11:00:00Z',
            }),
          ],
          skipped: [],
          httpRequests: 1,
        },
      ],
    });

    await syncProvider('testnet');
    await syncProvider('testnet');

    const stored = (await chargingStations.list())[0];
    expect(stored.status_code).toBe('CHARGING');
    expect(stored.status_live).toBe(1);
    expect(stored.status_updated_at).toBe('2026-01-01T11:00:00Z');
  });

  it('can downgrade a live status back to unavailable when the provider says so', async () => {
    useFake('testnet', {
      snapshots: [
        {
          stations: [
            station({
              status: 'AVAILABLE',
              statusKnown: true,
              statusLive: true,
              statusUpdatedAt: '2026-01-01T10:00:00Z',
            }),
          ],
          skipped: [],
          httpRequests: 1,
        },
        {
          stations: [
            station({
              status: 'OUT_OF_ORDER',
              statusKnown: true,
              statusLive: true,
              statusUpdatedAt: '2026-01-01T12:00:00Z',
            }),
          ],
          skipped: [],
          httpRequests: 1,
        },
      ],
    });

    await syncProvider('testnet');
    await syncProvider('testnet');

    expect((await chargingStations.list())[0].status_code).toBe('OUT_OF_ORDER');
  });
});

describe('new station creation', () => {
  it('adds a station that appears on a later run', async () => {
    useFake('testnet', {
      snapshots: [
        { stations: [station()], skipped: [], httpRequests: 1 },
        {
          stations: [
            station(),
            station({
              externalId: 'S-2',
              name: 'Nyamirambo Depot',
              latitude: -1.9833,
              longitude: 30.0447,
            }),
          ],
          skipped: [],
          httpRequests: 1,
        },
      ],
    });

    await syncProvider('testnet');
    const result = await syncProvider('testnet');

    expect(result.imported).toBe(1);
    expect(await chargingStations.countActive()).toBe(2);
  });
});

describe('station removal', () => {
  it('deactivates a station the provider stops reporting', async () => {
    useFake('testnet', {
      snapshots: [
        {
          stations: [
            station(),
            station({ externalId: 'S-2', name: 'Temporary Pop-up' }),
          ],
          skipped: [],
          httpRequests: 1,
        },
        { stations: [station()], skipped: [], httpRequests: 1 },
      ],
    });

    await syncProvider('testnet');
    expect(await chargingStations.countActive()).toBe(2);

    const result = await syncProvider('testnet');

    expect(result.deactivated).toBe(1);
    expect(await chargingStations.countActive()).toBe(1);
    expect((await chargingStations.list()).map((s) => s.external_id)).toEqual(['S-1']);
  });

  it('leaves the previous data intact when a run fails', async () => {
    useFake('testnet', {
      snapshots: [{ stations: [station()], skipped: [], httpRequests: 1 }],
    });
    await syncProvider('testnet');

    useFake('broken', { failures: 99 });
    const result = await syncProvider('broken');

    expect(result.status).toBe('failed');
    // The failing provider owns nothing, and the healthy data survives.
    expect(await chargingStations.countActive()).toBe(1);
  });
});

describe('duplicate detection', () => {
  it('merges the same physical station reported by two providers', async () => {
    useFake('ocpi-a', {
      snapshots: [
        {
          stations: [station({ providerKey: 'ocpi-a', externalId: 'LOC-7' })],
          skipped: [],
          httpRequests: 1,
        },
      ],
    });
    useFake('ocpi-b', {
      snapshots: [
        {
          stations: [station({ providerKey: 'ocpi-b', externalId: 'XYZ-99' })],
          skipped: [],
          httpRequests: 1,
        },
      ],
    });

    const first = await syncProvider('ocpi-a');
    const second = await syncProvider('ocpi-b');

    expect(first.imported).toBe(1);
    expect(second.duplicatesMerged).toBe(1);
    expect(await chargingStations.countActive()).toBe(1);

    // Both provider ids remain traceable.
    const claims = await chargingClaims.forStation((await chargingStations.list())[0].id);
    expect(claims).toHaveLength(2);
    expect(claims.map((c) => c.provider_key).sort()).toEqual(['ocpi-a', 'ocpi-b']);
  });

  it('keeps genuinely different stations apart', async () => {
    useFake('ocpi-a', {
      snapshots: [
        { stations: [station({ providerKey: 'ocpi-a', externalId: 'LOC-7' })], skipped: [], httpRequests: 1 },
      ],
    });
    useFake('ocpi-b', {
      snapshots: [
        {
          stations: [
            station({
              providerKey: 'ocpi-b',
              externalId: 'XYZ-99',
              name: 'Remera Depot',
              latitude: -1.9596,
              longitude: 30.1165,
            }),
          ],
          skipped: [],
          httpRequests: 1,
        },
      ],
    });

    await syncProvider('ocpi-a');
    await syncProvider('ocpi-b');

    expect(await chargingStations.countActive()).toBe(2);
  });
});

describe('unusable records', () => {
  it('skips a record with neither an id nor usable coordinates', async () => {
    // The adapter hands the record over in `stations`, so the sync engine
    // itself has to reject it.
    useFake('testnet', {
      snapshots: [
        {
          stations: [
            station({ externalId: null, name: null, latitude: null, longitude: null }),
          ],
          skipped: [],
          httpRequests: 1,
        },
      ],
    });

    const result = await syncProvider('testnet');

    expect(result.status).toBe('partial');
    expect(result.skippedInvalid).toBe(1);
    expect(await chargingStations.countActive()).toBe(0);
  });

  it('accepts a record that is missing optional fields', async () => {
    useFake('testnet', {
      snapshots: [
        {
          stations: [
            station({
              name: null,
              operator: null,
              address: null,
              city: null,
              evses: [],
            }),
          ],
          skipped: [],
          httpRequests: 1,
        },
      ],
    });

    const result = await syncProvider('testnet');

    expect(result.status).toBe('success');
    const stored = (await chargingStations.list())[0];
    expect(stored.external_id).toBe('S-1');
    expect(stored.city).toBeNull();
    expect(stored.connector_count).toBe(0);
  });
});

describe('failure and retry handling', () => {
  it('records a failure after exhausting retries', async () => {
    useFake('flaky', { failures: 99 });

    const result = await syncProvider('flaky');

    expect(result.status).toBe('failed');
    expect(result.error).toContain('simulated provider outage');

    const runs = await chargingSyncRuns.recent('flaky');
    expect(runs[0].status).toBe('failed');
    expect(runs[0].error).toContain('simulated provider outage');
  });

  it('succeeds after transient failures are retried', async () => {
    useFake('flaky', {
      failures: 2,
      snapshots: [{ stations: [station()], skipped: [], httpRequests: 3 }],
    });

    const result = await syncProvider('flaky');

    expect(result.status).toBe('success');
    expect(result.imported).toBe(1);
    expect(await chargingStations.countActive()).toBe(1);
  });

  it('skips a provider that has no credentials instead of failing', async () => {
    useFake('needskey', { configured: false });

    const result = await syncProvider('needskey');

    expect(result.status).toBe('skipped');
    expect(result.error).toBeNull();
  });

  it('refuses a second concurrent run for the same provider', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    __registerProvider({
      key: 'slow',
      displayName: 'Slow',
      kind: 'rest',
      accessNote: 'test',
      isConfigured: () => true,
      async fetchSnapshot() {
        await gate;
        return { stations: [station()], skipped: [], httpRequests: 1 };
      },
    });
    registered.push('slow');

    const first = syncProvider('slow');
    // Let the first run register itself as in-flight before racing it.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await syncProvider('slow');

    release();
    expect((await first).status).toBe('success');
    expect(second.status).toBe('skipped');
    expect(second.error).toMatch(/already running/i);
  });
});

describe('run bookkeeping', () => {
  it('records counts for the admin monitoring view', async () => {
    useFake('testnet', {
      snapshots: [
        {
          stations: [station(), station({ externalId: 'S-2', name: 'Depot Two' })],
          skipped: [],
          httpRequests: 4,
        },
      ],
    });

    await syncProvider('testnet');

    const run = (await chargingSyncRuns.recent('testnet'))[0];
    expect(run.provider_key).toBe('testnet');
    expect(run.status).toBe('success');
    expect(run.imported).toBe(2);
    expect(run.http_requests).toBe(4);
    expect(run.finished_at).not.toBeNull();
  });
});
