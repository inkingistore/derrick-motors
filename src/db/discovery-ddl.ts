/**
 * Vehicle-discovery schema.
 *
 * Design notes
 * ------------
 * - **Discovered vehicles never live in `cars`.** `cars` is the approved public
 *   inventory the whole site renders from; a discovery is an unverified claim
 *   about a listing on someone else's website. Keeping them in separate tables
 *   means no draft, duplicate candidate or unpriced vehicle can ever reach the
 *   public site by accident, and no filter has to get it right.
 * - `published_car_id` is the single link between the two, written only when an
 *   administrator approves and prices a vehicle. Publication is therefore
 *   idempotent: re-approving finds the row that already exists instead of
 *   creating a second one.
 * - Three prices stay three columns, never one: `source_price` (what the source
 *   published, in `source_currency`), `reference_price_*` (the admin's own Rwandan
 *   market reference, advisory only) and `retail_price_rwf` (the administrator's
 *   Derrick Motors price — the only one the public site may show).
 * - `powertrain_type` is recorded exactly as classified (BEV/PHEV/HEV/FCEV/ICE/
 *   unknown). The catalog filter decides what is publishable; the row keeps the
 *   truth either way so a wrong classification can be corrected later.
 * - Unknown values are stored as NULL. There is no sentinel default on any
 *   specification column, because a default would be an invented specification.
 *
 * Written in SQLite flavour and translated for Postgres by `engineSql()`, so
 * local dev (SQLite) and production (Supabase) share one schema definition.
 *
 * Kept in its own file (no imports, no side effects) so seed/export scripts can
 * reuse it without booting the application database connection.
 */
export const DISCOVERY_DDL = `
    CREATE TABLE IF NOT EXISTS discovery_sources (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      source_key      TEXT NOT NULL UNIQUE,
      display_name    TEXT NOT NULL,
      tier            TEXT NOT NULL DEFAULT 'candidate',
      kind            TEXT NOT NULL DEFAULT 'structured',
      base_url        TEXT,
      language        TEXT,
      country         TEXT,
      access_mode     TEXT NOT NULL DEFAULT 'public-structured',
      enabled         INTEGER NOT NULL DEFAULT 0,
      robots_policy   TEXT NOT NULL DEFAULT 'respect',
      rate_limit_json TEXT,
      config_json     TEXT,
      docs_url        TEXT,
      license_note    TEXT,
      status          TEXT NOT NULL DEFAULT 'pending',
      last_error      TEXT,
      last_attempt_at TEXT,
      last_success_at TEXT,
      created_at      TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS discovered_vehicles (
      id                        INTEGER PRIMARY KEY AUTOINCREMENT,
      -- Identity
      make                      TEXT,
      model                     TEXT,
      variant                   TEXT,
      model_year                INTEGER,
      vin                       TEXT,
      -- Classification
      powertrain_type           TEXT,
      vehicle_condition         TEXT,
      body_style                TEXT,
      vehicle_type              TEXT,
      -- Specifications (NULL means "the source did not say")
      transmission              TEXT,
      mileage_km                INTEGER,
      battery_capacity_kwh      REAL,
      electric_range_km         INTEGER,
      motor_power_kw            REAL,
      charging_specifications   TEXT,
      exterior_color            TEXT,
      interior_color            TEXT,
      seat_count                INTEGER,
      drivetrain                TEXT,
      -- Prices: three distinct concepts, never merged
      source_price              REAL,
      source_currency           TEXT,
      reference_price_min_rwf   INTEGER,
      reference_price_max_rwf   INTEGER,
      reference_price_label     TEXT,
      retail_price_rwf          INTEGER,
      -- Provenance
      source_key                TEXT,
      source_name               TEXT,
      source_url                TEXT,
      external_id               TEXT,
      source_title              TEXT,
      source_text               TEXT,
      availability_status       TEXT NOT NULL DEFAULT 'availability_unknown',
      primary_image             TEXT,
      images_json               TEXT,
      image_attribution         TEXT,
      images_stored             INTEGER NOT NULL DEFAULT 0,
      -- Review lifecycle
      review_status             TEXT NOT NULL DEFAULT 'DISCOVERED',
      verification_status       TEXT NOT NULL DEFAULT 'unverified',
      data_completeness         REAL NOT NULL DEFAULT 0,
      incomplete_fields         TEXT,
      approved_by               TEXT,
      approved_at               TEXT,
      published_car_id          INTEGER,
      rejected_reason           TEXT,
      -- Duplicate handling
      dedupe_key                TEXT,
      duplicate_of_id           INTEGER,
      duplicate_score           REAL,
      duplicate_decision        TEXT,
      -- Bookkeeping
      discovered_at             TEXT NOT NULL DEFAULT (datetime('now')),
      last_seen_at              TEXT,
      last_verified_at          TEXT,
      created_at                TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at                TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_discovered_vehicles_identity
      ON discovered_vehicles (make, model, model_year, variant);
    CREATE INDEX IF NOT EXISTS idx_discovered_vehicles_review
      ON discovered_vehicles (review_status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_discovered_vehicles_dedupe
      ON discovered_vehicles (dedupe_key);
    CREATE INDEX IF NOT EXISTS idx_discovered_vehicles_source
      ON discovered_vehicles (source_key, external_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_discovered_vehicles_external
      ON discovered_vehicles (source_key, external_id)
      WHERE external_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_discovered_vehicles_published
      ON discovered_vehicles (published_car_id);

    CREATE TABLE IF NOT EXISTS discovery_source_links (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id     INTEGER NOT NULL REFERENCES discovered_vehicles(id) ON DELETE CASCADE,
      source_key     TEXT NOT NULL,
      source_url     TEXT NOT NULL,
      external_id    TEXT,
      source_price   REAL,
      source_currency TEXT,
      title          TEXT,
      first_seen_at  TEXT NOT NULL DEFAULT (datetime('now')),
      last_seen_at   TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (source_key, source_url)
    );

    CREATE INDEX IF NOT EXISTS idx_discovery_source_links_vehicle
      ON discovery_source_links (vehicle_id);

    CREATE TABLE IF NOT EXISTS discovery_runs (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      source_key           TEXT NOT NULL,
      status               TEXT NOT NULL,
      trigger              TEXT NOT NULL DEFAULT 'scheduler',
      attempt              INTEGER NOT NULL DEFAULT 1,
      found                INTEGER NOT NULL DEFAULT 0,
      imported             INTEGER NOT NULL DEFAULT 0,
      updated              INTEGER NOT NULL DEFAULT 0,
      unchanged            INTEGER NOT NULL DEFAULT 0,
      duplicates           INTEGER NOT NULL DEFAULT 0,
      skipped_ineligible   INTEGER NOT NULL DEFAULT 0,
      skipped_invalid      INTEGER NOT NULL DEFAULT 0,
      images_downloaded    INTEGER NOT NULL DEFAULT 0,
      http_requests        INTEGER NOT NULL DEFAULT 0,
      robots_disallowed    INTEGER NOT NULL DEFAULT 0,
      error                TEXT,
      started_at           TEXT NOT NULL,
      finished_at          TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_discovery_runs_source
      ON discovery_runs (source_key, started_at DESC);

    CREATE TABLE IF NOT EXISTS discovery_errors (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id         INTEGER,
      source_key     TEXT,
      stage          TEXT NOT NULL,
      source_url     TEXT,
      message        TEXT NOT NULL,
      detail         TEXT,
      blocked        INTEGER NOT NULL DEFAULT 0,
      created_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_discovery_errors_created
      ON discovery_errors (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_discovery_errors_source
      ON discovery_errors (source_key, created_at DESC);

    CREATE TABLE IF NOT EXISTS discovery_decisions (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id     INTEGER NOT NULL,
      action         TEXT NOT NULL,
      actor          TEXT NOT NULL DEFAULT 'admin',
      detail         TEXT,
      created_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_discovery_decisions_vehicle
      ON discovery_decisions (vehicle_id, created_at DESC);
`;

/**
 * Additive migrations for deployments that already created these tables.
 *
 * Each entry is [table, column, column DDL]. Mirrors `CHARGING_ADDITIONS` so
 * both subsystems advance the same way, and so an upgrade never rewrites rows
 * already on disk.
 */
export const DISCOVERY_ADDITIONS: Array<[string, string, string]> = [];
