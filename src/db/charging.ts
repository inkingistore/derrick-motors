import crypto from 'node:crypto';
import { sql } from './connection';
import type { SqlParam } from './driver';
import { ensureChargingSchema } from './charging-schema';
import {
  buildDedupeKey,
  buildGeoKey,
  haversineMeters,
  normalizeText,
} from '../services/charging/normalize';
import type {
  AvailabilityStatus,
  NormalizedStation,
  StationFilter,
} from '../services/charging/types';

ensureChargingSchema();

/** SQL expression for "now" — `datetime('now')` on SQLite, `to_char(now(), …)` on Postgres. */
const NOW = sql.nowExpr;

const MERGE_RADIUS_M = 120;

export interface DataSourceRow {
  id: number;
  provider_key: string;
  display_name: string;
  kind: string;
  enabled: number;
  base_url: string | null;
  auth_mode: string;
  credential_env: string | null;
  config_json: string | null;
  docs_url: string | null;
  contact_note: string | null;
  status: string;
  last_error: string | null;
  last_attempt_at: string | null;
  last_success_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface StationRow {
  id: number;
  public_id: string;
  provider_key: string;
  external_id: string | null;
  dedupe_key: string | null;
  geo_key: string | null;
  name: string | null;
  operator: string | null;
  address: string | null;
  city: string | null;
  country: string;
  postal_code: string | null;
  latitude: number | null;
  longitude: number | null;
  geo_accuracy_m: number | null;
  evse_count: number;
  connector_count: number;
  max_power_kw: number | null;
  has_ac: number;
  has_dc: number;
  connector_types: string | null;
  opening_hours: string | null;
  access_type: string | null;
  reservations: number;
  status_known: number;
  status_live: number;
  status_code: string | null;
  status_updated_at: string | null;
  source_url: string | null;
  source_license: string | null;
  source_attribution: string | null;
  last_synced_at: string;
  last_updated_at: string | null;
  raw_json: string | null;
  active: number;
  deactivated_at: string | null;
  created_at: string;
  updated_at: string;
}

export const chargingDataSources = {
  async upsert(input: {
    providerKey: string;
    displayName: string;
    kind: string;
    enabled?: boolean;
    baseUrl?: string | null;
    authMode?: string;
    credentialEnv?: string | null;
    config?: unknown;
    docsUrl?: string | null;
    contactNote?: string | null;
  }): Promise<DataSourceRow> {
    const existing = await sql.get<DataSourceRow>(
      'SELECT * FROM charging_data_sources WHERE provider_key = ?',
      [input.providerKey]
    );

    if (existing) {
      await sql.run(
        `UPDATE charging_data_sources
         SET display_name = ?, kind = ?, enabled = ?, base_url = ?, auth_mode = ?,
             credential_env = ?, config_json = ?, docs_url = ?, contact_note = ?,
             updated_at = ${NOW}
         WHERE provider_key = ?`,
        [
          input.displayName,
          input.kind,
          input.enabled === undefined ? existing.enabled : input.enabled ? 1 : 0,
          input.baseUrl ?? existing.base_url,
          input.authMode ?? existing.auth_mode,
          input.credentialEnv ?? existing.credential_env,
          input.config === undefined ? existing.config_json : JSON.stringify(input.config),
          input.docsUrl ?? existing.docs_url,
          input.contactNote ?? existing.contact_note,
          input.providerKey,
        ]
      );
      return (await this.get(input.providerKey)) as DataSourceRow;
    }

    await sql.run(
      `INSERT INTO charging_data_sources
        (provider_key, display_name, kind, enabled, base_url, auth_mode,
         credential_env, config_json, docs_url, contact_note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.providerKey,
        input.displayName,
        input.kind,
        input.enabled ? 1 : 0,
        input.baseUrl ?? null,
        input.authMode ?? 'none',
        input.credentialEnv ?? null,
        input.config === undefined ? null : JSON.stringify(input.config),
        input.docsUrl ?? null,
        input.contactNote ?? null,
      ]
    );
    return (await this.get(input.providerKey)) as DataSourceRow;
  },

  async get(providerKey: string): Promise<DataSourceRow | null> {
    const row = await sql.get<DataSourceRow>(
      'SELECT * FROM charging_data_sources WHERE provider_key = ?',
      [providerKey]
    );
    return row ?? null;
  },

  async all(): Promise<DataSourceRow[]> {
    return sql.all<DataSourceRow>('SELECT * FROM charging_data_sources ORDER BY provider_key');
  },

  async enabled(): Promise<DataSourceRow[]> {
    return sql.all<DataSourceRow>(
      'SELECT * FROM charging_data_sources WHERE enabled = 1 ORDER BY provider_key'
    );
  },

  async markAttempt(providerKey: string): Promise<void> {
    await sql.run(
      `UPDATE charging_data_sources
       SET last_attempt_at = ${NOW}, updated_at = ${NOW}
       WHERE provider_key = ?`,
      [providerKey]
    );
  },

  async markResult(providerKey: string, status: string, error: string | null): Promise<void> {
    await sql.run(
      `UPDATE charging_data_sources
       SET status = ?,
           last_error = ?,
           last_success_at = CASE WHEN ? = 'connected' THEN ${NOW} ELSE last_success_at END,
           updated_at = ${NOW}
       WHERE provider_key = ?`,
      [status, error, status, providerKey]
    );
  },
};

function stablePublicId(station: NormalizedStation): string {
  const basis =
    station.externalId ||
    buildDedupeKey(station.name, station.operator, station.city) ||
    buildGeoKey(station.latitude, station.longitude) ||
    'unknown';
  const hash = crypto
    .createHash('sha256')
    .update(`${station.providerKey}:${basis}`)
    .digest('hex')
    .slice(0, 16);
  return `cs_${hash}`;
}

function deriveAggregates(station: NormalizedStation) {
  const connectors = station.evses.flatMap((evse) => evse.connectors);
  const types = Array.from(
    new Set(
      connectors
        .map((c) => c.connectorType)
        .filter((t) => t !== 'UNKNOWN')
    )
  );
  const powers = connectors
    .map((c) => c.maxPowerKw)
    .filter((p): p is number => typeof p === 'number' && p > 0);
  return {
    evseCount: station.evses.length || connectors.length,
    connectorCount: connectors.reduce(
      (sum, c) => sum + (Number.isFinite(c.quantity) && c.quantity > 0 ? c.quantity : 1),
      0
    ),
    maxPowerKw: powers.length ? Math.max(...powers) : null,
    hasAc: connectors.some((c) => c.powerType === 'AC') ? 1 : 0,
    hasDc: connectors.some((c) => c.powerType === 'DC') ? 1 : 0,
    connectorTypes: types.length ? types.join(',') : null,
  };
}

/**
 * Finds an existing station this provider record refers to.
 *
 * Three tiers, cheapest first:
 *  1. same provider + same external id  -> unambiguous re-report
 *  2. same normalized name/operator/city -> same physical site
 *  3. coordinates within 120 m and a compatible operator or name -> same site
 */
async function findExisting(
  station: NormalizedStation,
  dedupeKey: string | null,
  geoKey: string | null
): Promise<StationRow | null> {
  if (station.externalId) {
    const byExternal = await sql.get<StationRow>(
      'SELECT * FROM charging_stations WHERE provider_key = ? AND external_id = ? LIMIT 1',
      [station.providerKey, station.externalId]
    );
    if (byExternal) return byExternal;
  }

  if (dedupeKey) {
    const byKey = await sql.get<StationRow>(
      `SELECT * FROM charging_stations
       WHERE dedupe_key = ? AND active = 1
       ORDER BY id LIMIT 1`,
      [dedupeKey]
    );
    if (byKey) return byKey;
  }

  if (station.latitude !== null && station.longitude !== null) {
    const nameKey = (station.name || '').toLowerCase().trim();
    if (nameKey) {
      const nearby = await sql.all<StationRow>(
        `SELECT * FROM charging_stations
         WHERE active = 1 AND latitude IS NOT NULL AND longitude IS NOT NULL
           AND (geo_key = ? OR ABS(latitude - ?) < 0.002 AND ABS(longitude - ?) < 0.002)`,
        [geoKey, station.latitude, station.longitude]
      );

      for (const candidate of nearby) {
        if (candidate.latitude === null || candidate.longitude === null) continue;
        const distance = haversineMeters(
          station.latitude,
          station.longitude,
          candidate.latitude,
          candidate.longitude
        );
        if (distance > MERGE_RADIUS_M) continue;

        const sameName =
          (candidate.name || '').toLowerCase().trim() === nameKey;
        const sameOperator =
          normalizeText(candidate.operator)?.toLowerCase() ===
          normalizeText(station.operator)?.toLowerCase();
        if (sameName || (sameOperator && sameName !== false)) return candidate;
      }
    }
  }

  return null;
}

export type UpsertOutcome = 'inserted' | 'updated' | 'merged';

export const chargingStations = {
  /**
   * Inserts or updates one normalized station, merging duplicates and keeping a
   * claim row so every provider id stays traceable.
   */
  async upsert(
    station: NormalizedStation,
    now: string
  ): Promise<{ id: number; outcome: UpsertOutcome }> {
    const dedupeKey = buildDedupeKey(station.name, station.operator, station.city);
    const geoKey = buildGeoKey(station.latitude, station.longitude);
    const agg = deriveAggregates(station);
    const existing = await findExisting(station, dedupeKey, geoKey);

    const base = {
      name: station.name,
      operator: station.operator,
      address: station.address,
      city: station.city,
      country: station.country,
      postal_code: station.postalCode,
      latitude: station.latitude,
      longitude: station.longitude,
      geo_accuracy_m: station.geoAccuracyM,
      evse_count: agg.evseCount,
      connector_count: agg.connectorCount,
      max_power_kw: agg.maxPowerKw,
      has_ac: agg.hasAc,
      has_dc: agg.hasDc,
      connector_types: agg.connectorTypes,
      opening_hours:
        station.openingHours == null ? null : JSON.stringify(station.openingHours),
      access_type: station.accessType,
      reservations: station.reservations ? 1 : 0,
      last_synced_at: now,
      last_updated_at: station.lastUpdated,
      source_url: station.sourceUrl,
      source_license: station.sourceLicense,
      source_attribution: station.sourceAttribution,
      raw_json: JSON.stringify(station.raw ?? null),
      updated_at: now,
    };

    // Status is decided once, here, so the insert and update paths can never
    // disagree. A provider that reports no status must never downgrade real
    // availability we already hold.
    const statusFields = station.statusKnown
      ? {
          status_known: 1,
          status_live: station.statusLive ? 1 : 0,
          status_code: station.status,
          status_updated_at: station.statusUpdatedAt,
        }
      : existing
        ? {
            status_known: existing.status_known,
            status_live: existing.status_live,
            status_code: existing.status_code,
            status_updated_at: existing.status_updated_at,
          }
        : { status_known: 0, status_live: 0, status_code: null, status_updated_at: null };

    const merged = existing
      ? {
          ...Object.fromEntries(
            Object.entries(base).map(([key, value]) => [
              key,
              value === null || value === undefined ? (existing as never)[key] : value,
            ])
          ),
          // Status always travels with the update, otherwise a real status
          // change would never be written back.
          ...statusFields,
        }
      : base;

    let stationId: number;
    let outcome: UpsertOutcome;

    if (existing) {
      const sets = Object.keys(merged)
        .map((k) => `${k} = ?`)
        .join(', ');
      await sql.run(
        `UPDATE charging_stations SET ${sets} WHERE id = ?`,
        [...(Object.values(merged) as never[]), existing.id]
      );
      stationId = existing.id;
      outcome = existing.provider_key === station.providerKey ? 'updated' : 'merged';
    } else {
      const publicId = stablePublicId(station);
      stationId = await sql.insert(
        `INSERT INTO charging_stations (
           public_id, provider_key, external_id, dedupe_key, geo_key,
           name, operator, address, city, country, postal_code,
           latitude, longitude, geo_accuracy_m,
           evse_count, connector_count, max_power_kw, has_ac, has_dc,
           connector_types, opening_hours, access_type, reservations,
           status_known, status_live, status_code, status_updated_at,
           source_url, source_license, source_attribution,
           last_synced_at, last_updated_at, raw_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          publicId,
          station.providerKey,
          station.externalId,
          dedupeKey,
          geoKey,
          base.name,
          base.operator,
          base.address,
          base.city,
          base.country,
          base.postal_code,
          base.latitude,
          base.longitude,
          base.geo_accuracy_m,
          base.evse_count,
          base.connector_count,
          base.max_power_kw,
          base.has_ac,
          base.has_dc,
          base.connector_types,
          base.opening_hours,
          base.access_type,
          base.reservations,
          statusFields.status_known,
          statusFields.status_live,
          statusFields.status_code,
          statusFields.status_updated_at,
          base.source_url,
          base.source_license,
          base.source_attribution,
          now,
          base.last_updated_at,
          base.raw_json,
        ]
      );
      outcome = 'inserted';
    }

    await this.replaceChildren(stationId, station, now);
    await chargingClaims.record(stationId, station);
    return { id: stationId, outcome };
  },

  /** Child rows are rebuilt wholesale so removals upstream propagate. */
  async replaceChildren(
    stationId: number,
    station: NormalizedStation,
    now: string
  ): Promise<void> {
    await sql.run('DELETE FROM charging_evses WHERE station_id = ?', [stationId]);

    for (const evse of station.evses) {
      const evseId = await sql.insert(
        `INSERT INTO charging_evses
           (station_id, external_id, name, status_code, status_known, status_updated_at, last_updated)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          stationId,
          evse.externalId,
          evse.name,
          evse.statusKnown ? evse.status : null,
          evse.statusKnown ? 1 : 0,
          evse.statusUpdatedAt,
          station.lastUpdated,
        ]
      );

      for (const connector of evse.connectors) {
        await sql.run(
          `INSERT INTO charging_connectors
             (station_id, evse_id, external_id, connector_type, format, power_type,
              max_power_kw, quantity, nominal_voltage_v, nominal_current_a,
              status_code, status_known, status_updated_at, tariff_ids, last_updated)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            stationId,
            evseId,
            connector.externalId,
            connector.connectorType,
            connector.format,
            connector.powerType,
            connector.maxPowerKw,
            Number.isFinite(connector.quantity) && connector.quantity > 0
              ? Math.round(connector.quantity)
              : 1,
            connector.nominalVoltageV,
            connector.nominalCurrentA,
            connector.statusKnown ? connector.status : null,
            connector.statusKnown ? 1 : 0,
            connector.statusUpdatedAt,
            connector.tariffIds.length ? JSON.stringify(connector.tariffIds) : null,
            station.lastUpdated,
          ]
        );
      }
    }

    void now;

    await sql.run('DELETE FROM charging_tariffs WHERE station_id = ?', [stationId]);
    for (const tariff of station.tariffs) {
      await sql.run(
        `INSERT INTO charging_tariffs
           (station_id, external_id, tariff_type, currency, price_per_kwh,
            price_per_minute, valid_from, valid_to, min_price, max_price,
            raw_json, last_synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
        [
          stationId,
          tariff.externalId,
          tariff.tariffType,
          tariff.currency,
          tariff.pricePerKwh,
          tariff.pricePerMinute,
          tariff.validFrom,
          tariff.validTo,
          tariff.minPrice,
          tariff.maxPrice,
          JSON.stringify(tariff.raw ?? null),
          now,
        ]
      );
    }
  },

  /** Deactivates anything this provider previously reported but no longer does. */
  async deactivateMissing(
    providerKey: string,
    seenPublicIds: Set<string>,
    now: string
  ): Promise<number> {
    const rows = await sql.all<{ id: number; public_id: string }>(
      'SELECT id, public_id FROM charging_stations WHERE provider_key = ? AND active = 1',
      [providerKey]
    );

    let count = 0;
    for (const row of rows) {
      if (seenPublicIds.has(row.public_id)) continue;
      await sql.run(
        `UPDATE charging_stations
         SET active = 0, deactivated_at = ?, updated_at = ?
         WHERE id = ?`,
        [now, now, row.id]
      );
      count += 1;
    }
    return count;
  },

  async get(id: number): Promise<StationRow | null> {
    const row = await sql.get<StationRow>('SELECT * FROM charging_stations WHERE id = ?', [id]);
    return row ?? null;
  },

  async countActive(): Promise<number> {
    const row = await sql.get<{ c: number | bigint }>(
      'SELECT COUNT(*) AS c FROM charging_stations WHERE active = 1'
    );
    return Number(row?.c ?? 0);
  },

  async countByStatusKnown(known: 0 | 1): Promise<number> {
    const row = await sql.get<{ c: number | bigint }>(
      'SELECT COUNT(*) AS c FROM charging_stations WHERE active = 1 AND status_known = ?',
      [known]
    );
    return Number(row?.c ?? 0);
  },

  /** Active stations that have real coordinates, i.e. can be placed on a map. */
  async listMapped(filter: StationFilter = {}): Promise<StationRow[]> {
    const rows = await this.list(filter);
    return rows.filter(
      (station) => station.latitude !== null && station.longitude !== null
    );
  },

  /**
   * Public read path. Only active stations, only normalized columns, and the
   * availability wording is decided here rather than in the client.
   */
  async list(filter: StationFilter = {}): Promise<StationRow[]> {
    const where: string[] = ['active = 1'];
    const params: SqlParam[] = [];

    if (filter.city) {
      where.push('LOWER(city) = LOWER(?)');
      params.push(filter.city);
    }
    if (filter.bbox) {
      where.push('latitude BETWEEN ? AND ?', 'longitude BETWEEN ? AND ?');
      params.push(
        filter.bbox.minLat,
        filter.bbox.maxLat,
        filter.bbox.minLng,
        filter.bbox.maxLng
      );
    }
    if (filter.minPowerKw !== undefined) {
      where.push('max_power_kw >= ?');
      params.push(filter.minPowerKw);
    }
    if (filter.powerType) {
      where.push(filter.powerType === 'DC' ? 'has_dc = 1' : 'has_ac = 1');
    }
    if (filter.connectorType) {
      where.push(
        "(',' || REPLACE(COALESCE(connector_types,''), ', ', ',') || ',') LIKE ?"
      );
      params.push(`%,${filter.connectorType.toUpperCase()},%`);
    }

    const limit = Math.min(Math.max(filter.limit ?? 500, 1), 2000);
    return sql.all<StationRow>(
      `SELECT * FROM charging_stations WHERE ${where.join(' AND ')}
       ORDER BY LOWER(COALESCE(name, '')) LIMIT ?`,
      [...params, limit]
    );
  },
};

export const chargingEvses = {
  async forStation(stationId: number): Promise<Array<Record<string, unknown>>> {
    return sql.all<Record<string, unknown>>(
      'SELECT * FROM charging_evses WHERE station_id = ? ORDER BY id',
      [stationId]
    );
  },
};

export const chargingConnectors = {
  async forStation(stationId: number): Promise<
    Array<{
      connector_type: string;
      power_type: string;
      max_power_kw: number | null;
      qty: number;
    }>
  > {
    // CAST keeps COUNT(*) integral on Postgres, where it comes back as a string.
    return sql.all(
      `SELECT connector_type, power_type, MAX(max_power_kw) AS max_power_kw,
              CAST(COUNT(*) AS INTEGER) AS qty
       FROM charging_connectors WHERE station_id = ?
       GROUP BY connector_type, power_type
       ORDER BY max_power_kw DESC`,
      [stationId]
    );
  },
};

export const chargingClaims = {
  async record(stationId: number, station: NormalizedStation): Promise<void> {
    await sql.run(
      `INSERT INTO charging_station_claims
         (station_id, provider_key, external_id, source_url, seen_at, raw_json)
       VALUES (?, ?, ?, ?, ${NOW}, ?)
       ON CONFLICT (station_id, provider_key, external_id)
       DO UPDATE SET seen_at = ${NOW}, source_url = excluded.source_url, raw_json = excluded.raw_json`,
      [
        stationId,
        station.providerKey,
        station.externalId,
        station.sourceUrl,
        JSON.stringify(station.raw ?? null),
      ]
    );
  },

  async forStation(stationId: number): Promise<
    Array<{
      provider_key: string;
      external_id: string | null;
      source_url: string | null;
      seen_at: string;
    }>
  > {
    return sql.all(
      'SELECT provider_key, external_id, source_url, seen_at FROM charging_station_claims WHERE station_id = ? ORDER BY id',
      [stationId]
    );
  },
};

export const chargingStatus = {
  async record(entries: Array<{
    stationId: number;
    connectorId: number | null;
    providerKey: string;
    status: AvailabilityStatus;
    observedAt: string;
  }>): Promise<void> {
    for (const entry of entries) {
      await sql.run(
        `INSERT INTO charging_status
           (station_id, connector_id, provider_key, status_code, observed_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
        [entry.stationId, entry.connectorId, entry.providerKey, entry.status, entry.observedAt]
      );
    }
  },

  async latestForStation(
    stationId: number
  ): Promise<{ status_code: string; observed_at: string } | undefined> {
    return sql.get<{ status_code: string; observed_at: string }>(
      `SELECT status_code, observed_at FROM charging_status
       WHERE station_id = ? ORDER BY observed_at DESC LIMIT 1`,
      [stationId]
    );
  },
};

export interface SyncRunRow {
  id: number;
  provider_key: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  attempt: number;
  triggered_by: string;
  imported: number;
  updated: number;
  unchanged: number;
  deactivated: number;
  duplicates_merged: number;
  skipped_invalid: number;
  http_requests: number;
  error: string | null;
}

export const chargingSyncRuns = {
  async start(providerKey: string, triggeredBy: string, attempt = 1): Promise<number> {
    return sql.insert(
      `INSERT INTO charging_sync_runs
         (provider_key, started_at, status, triggered_by, attempt)
       VALUES (?, ${NOW}, 'running', ?, ?)`,
      [providerKey, triggeredBy, attempt]
    );
  },

  async finish(
    runId: number,
    outcome: {
      status: string;
      imported: number;
      updated: number;
      unchanged: number;
      deactivated: number;
      duplicatesMerged: number;
      skippedInvalid: number;
      httpRequests: number;
      error: string | null;
    }
  ): Promise<void> {
    await sql.run(
      `UPDATE charging_sync_runs SET
         finished_at = ${NOW}, status = ?, imported = ?, updated = ?,
         unchanged = ?, deactivated = ?, duplicates_merged = ?,
         skipped_invalid = ?, http_requests = ?, error = ?
       WHERE id = ?`,
      [
        outcome.status,
        outcome.imported,
        outcome.updated,
        outcome.unchanged,
        outcome.deactivated,
        outcome.duplicatesMerged,
        outcome.skippedInvalid,
        outcome.httpRequests,
        outcome.error,
        runId,
      ]
    );
  },

  async recent(providerKey?: string, limit = 20): Promise<SyncRunRow[]> {
    if (providerKey) {
      return sql.all<SyncRunRow>(
        'SELECT * FROM charging_sync_runs WHERE provider_key = ? ORDER BY id DESC LIMIT ?',
        [providerKey, limit]
      );
    }
    return sql.all<SyncRunRow>('SELECT * FROM charging_sync_runs ORDER BY id DESC LIMIT ?', [
      limit,
    ]);
  },

  async lastSuccess(providerKey: string): Promise<SyncRunRow | null> {
    const row = await sql.get<SyncRunRow>(
      `SELECT * FROM charging_sync_runs
       WHERE provider_key = ? AND status IN ('success','partial')
       ORDER BY id DESC LIMIT 1`,
      [providerKey]
    );
    return row ?? null;
  },

  async lastFailure(providerKey: string): Promise<SyncRunRow | null> {
    const row = await sql.get<SyncRunRow>(
      `SELECT * FROM charging_sync_runs
       WHERE provider_key = ? AND status = 'failed'
       ORDER BY id DESC LIMIT 1`,
      [providerKey]
    );
    return row ?? null;
  },
};

/** Runs a unit of work in a transaction so a mid-sync crash cannot half-apply. */
export async function withChargingTransaction<T>(fn: () => Promise<T>): Promise<T> {
  return sql.tx(fn);
}
