import { db } from './connection';

/**
 * Charging-station schema.
 *
 * Design notes
 * ------------
 * - Provider-agnostic: nothing here is named after a specific network. Every
 *   record carries `provider_key` and an optional `external_id` so we can trace
 *   data back to whoever supplied it.
 * - OCPI's object graph is Location -> EVSE -> Connector, so `charging_evses`
 *   exists as an intermediate table. Availability lives in its own table
 *   because it is time-varying and frequently absent.
 * - `charging_station_claims` records that a provider claimed a given physical
 *   station. Duplicate merging then keeps every provider id instead of
 *   overwriting one with the other.
 * - `status_known` vs `status_live`: many providers publish a coarse
 *   "operational / not verified" flag but nothing real-time. Only `status_live`
 *   licenses the site to show a live availability.
 */
export function ensureChargingSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS charging_data_sources (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_key   TEXT NOT NULL UNIQUE,
      display_name   TEXT NOT NULL,
      kind           TEXT NOT NULL,
      enabled        INTEGER NOT NULL DEFAULT 0,
      base_url       TEXT,
      auth_mode      TEXT NOT NULL DEFAULT 'none',
      credential_env TEXT,
      config_json    TEXT,
      docs_url       TEXT,
      contact_note   TEXT,
      status         TEXT NOT NULL DEFAULT 'pending',
      last_error     TEXT,
      last_attempt_at TEXT,
      last_success_at TEXT,
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS charging_stations (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      public_id      TEXT NOT NULL UNIQUE,
      provider_key   TEXT NOT NULL,
      external_id    TEXT,
      dedupe_key     TEXT,
      geo_key        TEXT,
      name           TEXT,
      operator       TEXT,
      address        TEXT,
      city           TEXT,
      country        TEXT NOT NULL DEFAULT 'RW',
      postal_code    TEXT,
      latitude       REAL,
      longitude      REAL,
      geo_accuracy_m INTEGER,
      evse_count     INTEGER NOT NULL DEFAULT 0,
      connector_count INTEGER NOT NULL DEFAULT 0,
      max_power_kw   REAL,
      has_ac         INTEGER NOT NULL DEFAULT 0,
      has_dc         INTEGER NOT NULL DEFAULT 0,
      connector_types TEXT,
      opening_hours  TEXT,
      access_type    TEXT,
      reservations   INTEGER NOT NULL DEFAULT 0,
      status_known   INTEGER NOT NULL DEFAULT 0,
      status_live    INTEGER NOT NULL DEFAULT 0,
      status_code    TEXT,
      status_updated_at TEXT,
      source_url     TEXT,
      source_license TEXT,
      source_attribution TEXT,
      last_synced_at TEXT NOT NULL,
      last_updated_at TEXT,
      raw_json       TEXT,
      active         INTEGER NOT NULL DEFAULT 1,
      deactivated_at TEXT,
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_charging_stations_geo
      ON charging_stations (country, latitude, longitude);
    CREATE INDEX IF NOT EXISTS idx_charging_stations_dedupe
      ON charging_stations (dedupe_key);
    CREATE INDEX IF NOT EXISTS idx_charging_stations_geo_key
      ON charging_stations (geo_key);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_charging_stations_external
      ON charging_stations (provider_key, external_id)
      WHERE external_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS charging_evses (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      station_id   INTEGER NOT NULL REFERENCES charging_stations(id) ON DELETE CASCADE,
      external_id  TEXT,
      name         TEXT,
      status_code  TEXT,
      status_known INTEGER NOT NULL DEFAULT 0,
      status_updated_at TEXT,
      last_updated TEXT,
      UNIQUE (station_id, external_id)
    );

    CREATE TABLE IF NOT EXISTS charging_connectors (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      station_id   INTEGER NOT NULL REFERENCES charging_stations(id) ON DELETE CASCADE,
      evse_id      INTEGER REFERENCES charging_evses(id) ON DELETE CASCADE,
      external_id  TEXT,
      connector_type TEXT NOT NULL,
      format       TEXT,
      power_type   TEXT NOT NULL,
      max_power_kw REAL,
      quantity     INTEGER NOT NULL DEFAULT 1,
      nominal_voltage_v REAL,
      nominal_current_a REAL,
      status_code  TEXT,
      status_known INTEGER NOT NULL DEFAULT 0,
      status_updated_at TEXT,
      tariff_ids  TEXT,
      last_updated TEXT,
      UNIQUE (station_id, external_id)
    );

    CREATE INDEX IF NOT EXISTS idx_charging_connectors_type
      ON charging_connectors (connector_type);

    CREATE TABLE IF NOT EXISTS charging_tariffs (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      station_id   INTEGER NOT NULL REFERENCES charging_stations(id) ON DELETE CASCADE,
      connector_id INTEGER REFERENCES charging_connectors(id) ON DELETE CASCADE,
      external_id  TEXT,
      tariff_type  TEXT,
      currency     TEXT,
      price_per_kwh REAL,
      price_per_minute REAL,
      valid_from   TEXT,
      valid_to     TEXT,
      min_price    REAL,
      max_price    REAL,
      raw_json     TEXT,
      last_synced_at TEXT NOT NULL,
      UNIQUE (station_id, connector_id, external_id)
    );

    CREATE TABLE IF NOT EXISTS charging_status (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      station_id   INTEGER NOT NULL REFERENCES charging_stations(id) ON DELETE CASCADE,
      connector_id INTEGER REFERENCES charging_connectors(id) ON DELETE CASCADE,
      provider_key TEXT NOT NULL,
      status_code  TEXT NOT NULL,
      observed_at  TEXT NOT NULL,
      UNIQUE (station_id, connector_id, status_code, observed_at)
    );

    CREATE INDEX IF NOT EXISTS idx_charging_status_station
      ON charging_status (station_id, observed_at DESC);

    CREATE TABLE IF NOT EXISTS charging_station_claims (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      station_id   INTEGER NOT NULL REFERENCES charging_stations(id) ON DELETE CASCADE,
      provider_key TEXT NOT NULL,
      external_id  TEXT,
      source_url   TEXT,
      seen_at      TEXT NOT NULL,
      raw_json     TEXT,
      UNIQUE (station_id, provider_key, external_id)
    );

    CREATE TABLE IF NOT EXISTS charging_sync_runs (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_key TEXT NOT NULL,
      started_at   TEXT NOT NULL,
      finished_at  TEXT,
      status       TEXT NOT NULL,
      attempt      INTEGER NOT NULL DEFAULT 1,
      triggered_by TEXT NOT NULL DEFAULT 'scheduler',
      imported     INTEGER NOT NULL DEFAULT 0,
      updated      INTEGER NOT NULL DEFAULT 0,
      unchanged    INTEGER NOT NULL DEFAULT 0,
      deactivated  INTEGER NOT NULL DEFAULT 0,
      duplicates_merged INTEGER NOT NULL DEFAULT 0,
      skipped_invalid INTEGER NOT NULL DEFAULT 0,
      http_requests INTEGER NOT NULL DEFAULT 0,
      error        TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_charging_sync_runs_provider
      ON charging_sync_runs (provider_key, started_at DESC);
  `);

  // Additive migrations for databases created before a column existed.
  const additions: Array<[string, string, string]> = [
    ['charging_stations', 'status_live', 'INTEGER NOT NULL DEFAULT 0'],
    ['charging_stations', 'dedupe_key', 'TEXT'],
    ['charging_stations', 'geo_key', 'TEXT'],
    ['charging_connectors', 'quantity', 'INTEGER NOT NULL DEFAULT 1'],
  ];
  for (const [table, column, ddl] of additions) {
    const columns = db
      .prepare(`PRAGMA table_info(${table})`)
      .all() as unknown as Array<{ name: string }>;
    if (!columns.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    }
  }
}
