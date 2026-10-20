/**
 * Internal dealer / vehicle-model / offer schema ("CRM" for short).
 *
 * Design notes
 * ------------
 * - **This is internal data, never public data.** Dealers, their contacts, their
 *   asking prices and their photos are commercially sensitive and are read only
 *   behind `requireAdmin`. Nothing here is ever exposed by a public route, and
 *   no public route joins any of these tables.
 * - **`cars` and `leads` are not touched.** The public catalog keeps its own
 *   table and its own shape. A canonical model may later publish *one*
 *   representative `cars` row, but that is a deliberate, separate gate; these
 *   tables never write `cars` on their own and never change `cars.status`.
 * - **Identity is never proven by a key.** There is deliberately **no unique
 *   index** on `(make_key, model_key, model_year)`, or on any semantic column of
 *   `vehicle_models`. Make+model+year identifies a *candidate to review*, never a
 *   merge. Variant and trim are kept precisely so a reviewer can tell two real
 *   models apart. The only unique key is the opaque `public_id`.
 * - **Two units of one model are two rows.** `physical_vehicles` is the unit
 *   level (a specific car), so nothing collapses them. `internal_ref` is a
 *   generated serial number used to talk about a car, not a claim about identity.
 * - **Offers keep their own truth.** Price, availability, photos and verification
 *   time live on the offer, so two dealers' offers for the same model cannot
 *   overwrite each other.
 * - **Nothing is hard-deleted.** Every table carries `archived_at` (or a status
 *   with an `archived` value); history is preserved by archiving and by appending
 *   to `activity_events`, never by deleting rows.
 * - **One active offer per (dealer, vehicle), and only that.** Enforced by a
 *   partial unique index, so a dealer can never have two simultaneously live
 *   offers for the same car while every earlier offer remains readable. A plain
 *   `UNIQUE` would forbid the second row ever and destroy history.
 *
 * Written in SQLite flavour and translated for Postgres by `engineSql()`, so
 * local dev (SQLite) and production (Supabase) share one schema definition.
 *
 * Kept in its own file (no imports, no side effects) so seed/export scripts can
 * reuse it without booting the application database connection.
 */
export const CRM_DDL = `
    CREATE TABLE IF NOT EXISTS dealers (
      id                       INTEGER PRIMARY KEY AUTOINCREMENT,
      public_id                TEXT NOT NULL UNIQUE,
      name                     TEXT NOT NULL,
      legal_name               TEXT,
      phone                    TEXT,
      email                    TEXT,
      whatsapp                 TEXT,
      location                 TEXT,
      city                     TEXT,
      country                  TEXT DEFAULT 'RW',
      supported_vehicle_types  TEXT,
      status                   TEXT NOT NULL DEFAULT 'prospect',
                               -- prospect|active|inactive
      notes                    TEXT,
      archived_at              TEXT,
      created_at               TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at               TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_dealers_status ON dealers (status);
    CREATE INDEX IF NOT EXISTS idx_dealers_name ON dealers (name);

    CREATE TABLE IF NOT EXISTS vehicle_models (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      -- The ONLY unique key on this table: opaque, makes no claim about identity.
      public_id             TEXT NOT NULL UNIQUE,
      make                  TEXT NOT NULL,
      model                 TEXT NOT NULL,
      variant               TEXT,
      trim                  TEXT,
      model_year            INTEGER,
      body_style            TEXT,
      powertrain_type       TEXT,
      canonical_specs_json  TEXT,
      -- Normalized, advisory only: used to look for candidates, never to merge.
      make_key              TEXT NOT NULL,
      model_key             TEXT NOT NULL,
      dedupe_key            TEXT NOT NULL,
      review_status         TEXT NOT NULL DEFAULT 'DRAFT',
                            -- DRAFT|NEEDS_DATA|READY|PUBLISHED|WITHDRAWN|ARCHIVED
      duplicate_of_id       INTEGER REFERENCES vehicle_models(id),
      duplicate_score       TEXT,
                            -- definite|probable|possible|none (same scale as
                            -- physical_vehicles.duplicate_score; a flag for the
                            -- review queue, never a merge — C24)
      duplicate_decision    TEXT,
      duplicate_decided_by  TEXT,
      duplicate_decided_at  TEXT,
      publication_status    TEXT NOT NULL DEFAULT 'INTERNAL',
                            -- INTERNAL|APPROVED|PUBLISHED|WITHDRAWN
      published_car_id      INTEGER,
      listing_price_rwf     INTEGER,
      approved_by           TEXT,
      approved_at           TEXT,
      archived_at           TEXT,
      created_at            TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_vehicle_models_identity ON vehicle_models (make_key, model_key);
    CREATE INDEX IF NOT EXISTS idx_vehicle_models_dedupe ON vehicle_models (dedupe_key);
    CREATE INDEX IF NOT EXISTS idx_vehicle_models_review ON vehicle_models (review_status);
    CREATE INDEX IF NOT EXISTS idx_vehicle_models_publication ON vehicle_models (publication_status);
    -- NO UNIQUE INDEX ON (make_key, model_key, model_year). Deliberate: identity
    -- is a candidate to review, never proof. See the header notes.

    CREATE TABLE IF NOT EXISTS physical_vehicles (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      public_id             TEXT NOT NULL UNIQUE,
      -- A generated serial, NOT an identity claim. The way we name a specific car.
      internal_ref          TEXT NOT NULL UNIQUE,
      model_id              INTEGER NOT NULL REFERENCES vehicle_models(id),
      vin                   TEXT,
      plate                 TEXT,
      condition             TEXT,
      mileage_km            INTEGER,
      exterior_color        TEXT,
      interior_color        TEXT,
      location              TEXT,
      ownership             TEXT DEFAULT 'unknown',
                            -- derrick|dealer|unknown
      operational_status    TEXT NOT NULL DEFAULT 'unknown',
                            -- available|reserved|sold|in_transit|unknown
                            -- internal only; NEVER written to cars.status
      -- A LINK to an existing website listing, not a copy of it and not a claim
      -- to publish one. Read-only: nothing here ever writes, publishes or
      -- changes the status of the referenced cars row (added at owner
      -- approval, Step A). A soft reference, deliberately not a foreign key,
      -- because cars is a JSON document table and this must stay additive.
      cars_id               INTEGER,
      duplicate_of_id       INTEGER REFERENCES physical_vehicles(id),
      duplicate_score       TEXT,
      duplicate_decision    TEXT,
      duplicate_decided_by  TEXT,
      duplicate_decided_at  TEXT,
      archived_at           TEXT,
      created_at            TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_physical_vehicles_model ON physical_vehicles (model_id);
    CREATE INDEX IF NOT EXISTS idx_physical_vehicles_vin ON physical_vehicles (vin);
    CREATE INDEX IF NOT EXISTS idx_physical_vehicles_plate ON physical_vehicles (plate);
    CREATE INDEX IF NOT EXISTS idx_physical_vehicles_status ON physical_vehicles (operational_status);

    CREATE TABLE IF NOT EXISTS dealer_offers (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      public_id             TEXT NOT NULL UNIQUE,
      dealer_id             INTEGER NOT NULL REFERENCES dealers(id),
      physical_vehicle_id   INTEGER NOT NULL REFERENCES physical_vehicles(id),
      -- Whole RWF, never minor units. NULL means the dealer has not quoted yet.
      asking_price          INTEGER,
      currency              TEXT NOT NULL DEFAULT 'RWF',
      availability          TEXT NOT NULL DEFAULT 'unknown',
                            -- confirmed|unconfirmed|withdrawn|expired|unknown
      source_url            TEXT,
      reference_url         TEXT,
      notes                 TEXT,
      verified_at           TEXT,
      verified_by           TEXT,
      status                TEXT NOT NULL DEFAULT 'draft',
                            -- draft|pending_verification|active|unavailable|withdrawn|archived
      superseded_by_id      INTEGER REFERENCES dealer_offers(id),
      archived_at           TEXT,
      created_at            TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_dealer_offers_dealer ON dealer_offers (dealer_id);
    CREATE INDEX IF NOT EXISTS idx_dealer_offers_vehicle ON dealer_offers (physical_vehicle_id);
    CREATE INDEX IF NOT EXISTS idx_dealer_offers_status ON dealer_offers (status);
    CREATE INDEX IF NOT EXISTS idx_dealer_offers_availability ON dealer_offers (availability);
    CREATE INDEX IF NOT EXISTS idx_dealer_offers_verified ON dealer_offers (verified_at);

    -- A dealer may not have two simultaneously ACTIVE offers for one car, but may
    -- keep every earlier offer. The predicate is what makes the second part true:
    -- rows outside status='active' do not collide and history accumulates.
    CREATE UNIQUE INDEX IF NOT EXISTS ux_dealer_offers_one_active
      ON dealer_offers (dealer_id, physical_vehicle_id)
      WHERE status = 'active';

    CREATE TABLE IF NOT EXISTS offer_photos (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      offer_id           INTEGER NOT NULL REFERENCES dealer_offers(id),
      url                TEXT NOT NULL,
      attribution        TEXT,
      position           INTEGER NOT NULL DEFAULT 0,
      is_representative  INTEGER NOT NULL DEFAULT 0,
      archived_at        TEXT,
      created_at         TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_offer_photos_offer ON offer_photos (offer_id, position);

    -- One append-only log for every entity above. The subject is a soft
    -- (subject_type, subject_id) pair, not a foreign key, so a single table can
    -- record changes to dealers, models, units and offers alike.
    CREATE TABLE IF NOT EXISTS activity_events (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      subject_type  TEXT NOT NULL,
                    -- dealer|vehicle_model|physical_vehicle|dealer_offer
      subject_id    INTEGER NOT NULL,
      actor         TEXT NOT NULL,
      action        TEXT NOT NULL,
      from_state    TEXT,
      to_state      TEXT,
      detail_json   TEXT,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_activity_events_subject
      ON activity_events (subject_type, subject_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_activity_events_action ON activity_events (action);
    CREATE INDEX IF NOT EXISTS idx_activity_events_created ON activity_events (created_at DESC);
`;

/**
 * Additive migrations for deployments that already created these tables.
 *
 * Each entry is [table, column, column DDL]. Mirrors `CHARGING_ADDITIONS` and
 * `DISCOVERY_ADDITIONS` so every subsystem advances the same way, and so an
 * upgrade never rewrites rows already on disk.
 */
export const CRM_ADDITIONS: Array<[string, string, string]> = [
  // Step A (owner approved): a physical vehicle may point at an existing
  // website listing. Added per column so a database that already has the CRM
  // tables gains the field without a rewrite.
  ['physical_vehicles', 'cars_id', 'INTEGER'],
];
