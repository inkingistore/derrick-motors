import { Router } from 'express';
import { requireAdmin } from '../middleware/require-admin';
import { config } from '../config';
import {
  chargingConnectors,
  chargingStations,
  chargingSyncRuns,
} from '../db/charging';
import { providerHealth, syncAllProviders, syncProvider } from '../services/charging/sync';
import { CHARGING_PROVIDERS, getProvider } from '../services/charging/providers';
import { normalizeConnectorType, normalizeNumber, normalizeText } from '../services/charging/normalize';
import type { StationFilter } from '../services/charging/types';

/**
 * Charging station API.
 *
 * Public responses are provider-agnostic: no provider keys, endpoints or
 * credentials. Availability wording is decided server-side so a client can
 * never render a fabricated status.
 */

export const chargingRouter = Router();

/**
 * Deliberately does not claim nationwide coverage. The set shown is whatever
 * the connected sources actually provide.
 */
const COVERAGE_NOTE =
  'Charging stations from connected networks and data sources. Coverage depends on which providers are connected.';

const AVAILABILITY_UNAVAILABLE = 'Availability unavailable';

function parseBbox(
  raw: unknown
): StationFilter['bbox'] | undefined {
  const text = normalizeText(raw);
  if (!text) return undefined;
  const parts = text.split(',').map((part) => normalizeNumber(part.trim()));
  if (parts.length !== 4 || parts.some((value) => value === null)) return undefined;
  const [minLat, minLng, maxLat, maxLng] = parts as number[];
  return { minLat, minLng, maxLat, maxLng };
}

function parseFilter(query: Record<string, unknown>): StationFilter {
  const filter: StationFilter = {};

  const city = normalizeText(query.city);
  if (city) filter.city = city;

  const connectorType = normalizeText(query.connector_type);
  if (connectorType) {
    filter.connectorType = normalizeConnectorType(connectorType);
  }

  const powerType = normalizeText(query.power_type)?.toUpperCase();
  if (powerType === 'AC' || powerType === 'DC') {
    filter.powerType = powerType;
  }

  const minPower = normalizeNumber(query.min_power_kw);
  if (minPower !== null && minPower >= 0) filter.minPowerKw = minPower;

  const bbox = parseBbox(query.bbox);
  if (bbox) filter.bbox = bbox;

  filter.limit = normalizeNumber(query.limit) ?? 500;

  return filter;
}

/**
 * GET /api/charging/stations
 * Filters: city, connector_type, power_type, min_power_kw, bbox=minLat,minLng,maxLat,maxLng
 */
chargingRouter.get('/stations', async (req, res) => {
  const filter = parseFilter(req.query as Record<string, unknown>);
  const rows = await chargingStations.list(filter);

  const stations = await Promise.all(
    rows.map(async (row) => {
      const connectors = await chargingConnectors.forStation(row.id);

      // A status is only published when the provider actually supplies a live
      // one. Everything else reads as unavailable rather than guessed.
      const availability =
        row.status_live === 1 && row.status_code ? row.status_code : AVAILABILITY_UNAVAILABLE;

      return {
        id: row.public_id,
        name: row.name,
        operator: row.operator,
        address: row.address,
        city: row.city,
        country: row.country,
        latitude: row.latitude,
        longitude: row.longitude,
        evseCount: row.evse_count,
        connectorCount: row.connector_count,
        maxPowerKw: row.max_power_kw,
        hasAc: row.has_ac === 1,
        hasDc: row.has_dc === 1,
        connectorTypes: row.connector_types ? row.connector_types.split(',') : [],
        connectors: connectors.map((connector) => ({
          type: connector.connector_type,
          powerType: connector.power_type,
          maxPowerKw: connector.max_power_kw,
          quantity: connector.qty,
        })),
        accessType: row.access_type,
        reservations: row.reservations === 1,
        availability,
        availabilityIsLive: row.status_live === 1,
        lastSyncedAt: row.last_synced_at,
        lastUpdatedAt: row.last_updated_at,
        source: row.source_attribution,
        sourceUrl: row.source_url,
      };
    })
  );

  res.json({
    coverageNote: COVERAGE_NOTE,
    count: stations.length,
    stations,
  });
});

/** GET /api/charging/meta - what is connected, without exposing credentials. */
chargingRouter.get('/meta', async (_req, res) => {
  const health = await providerHealth();
  const connected = health.filter((provider) => provider.configured).length;

  res.json({
    coverageNote: COVERAGE_NOTE,
    totalStations: await chargingStations.countActive(),
    withLiveAvailability: await chargingStations.countByStatusKnown(1),
    /** Stations we can actually place on a map. */
    mappedStations: (await chargingStations.listMapped()).length,
    providers: {
      total: health.length,
      configured: connected,
      names: health.filter((p) => p.configured).map((p) => p.displayName),
    },
    // The Mapbox token is a browser-facing public token restricted to this
    // site's domains; it is absent entirely when no map is configured.
    map: config.charging.map.mapboxToken
      ? {
          token: config.charging.map.mapboxToken,
          style: config.charging.map.mapboxStyle,
          center: [config.charging.map.centerLng, config.charging.map.centerLat],
          zoom: config.charging.map.defaultZoom,
        }
      : null,
    lastSyncAt:
      health
        .map((provider) => provider.lastSuccessAt)
        .filter((value): value is string => Boolean(value))
        .sort()
        .pop() ?? null,
  });
});

/** GET /api/charging/health - admin monitoring. */
chargingRouter.get('/health', requireAdmin, async (_req, res) => {
  const [health, runs] = await Promise.all([
    providerHealth(),
    chargingSyncRuns.recent(undefined, 25),
  ]);

  res.json({
    totalStations: await chargingStations.countActive(),
    providers: health,
    recentRuns: runs.map((run) => ({
      provider: run.provider_key,
      status: run.status,
      startedAt: run.started_at,
      finishedAt: run.finished_at,
      imported: run.imported,
      updated: run.updated,
      deactivated: run.deactivated,
      duplicatesMerged: run.duplicates_merged,
      skippedInvalid: run.skipped_invalid,
      httpRequests: run.http_requests,
      error: run.error,
    })),
  });
});

/** POST /api/charging/sync - trigger a sync (all providers, or one). */
chargingRouter.post('/sync', requireAdmin, async (req, res) => {
  const provider = normalizeText((req.body as { provider?: unknown })?.provider);

  if (provider && !getProvider(provider)) {
    return res.status(400).json({
      error: `Unknown charging provider: ${provider}`,
      knownProviders: CHARGING_PROVIDERS.map((p) => p.key),
    });
  }

  try {
    const results = provider
      ? [await syncProvider(provider, { triggeredBy: 'admin' })]
      : await syncAllProviders({ triggeredBy: 'admin' });
    res.json({ results });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});
