/**
 * Customer schema ("Customer" foundation).
 *
 * Design notes
 * ------------
 * - **The canonical profile.** An owner decision made the Customer the canonical
 *   customer profile (Option A). Existing `leads` rows stay the *original record
 *   of an inquiry* and are never rewritten, migrated or merged; a Customer simply
 *   points at the leads that belong to it. See `customer_leads` below.
 * - **`cars` and `leads` are not touched.** `leads` is a JSON-document table
 *   (`leads(id, data)`), not a relational one, so a Customer can only reference it
 *   **softly** by `lead_id`. There is deliberately **no foreign key** to `leads`,
 *   because there is no relational `leads` table to point at — and because a
 *   foreign key would make archiving or pruning a lead cascade into customer
 *   history, which §7.6 forbids.
 * - **Nothing is hard-deleted.** Archiving is `status='archived'` plus
 *   `archived_at`, so a profile and its whole audit trail survive.
 * - **No automatic identity claim.** `name_key` is stored and indexed so the
 *   repository can *suggest* near-duplicates on creation, exactly as
 *   `vehicle_models` and `dealers` do. It is **never** a unique constraint: two
 *   people may genuinely share a name, and C24-C26 forbid merging on a key.
 *
 * Written in SQLite flavour and translated for Postgres by `engineSql()`, so
 * local dev (SQLite) and production (Supabase) share one schema definition.
 *
 * Kept in its own file (no imports, no side effects) so seed/export scripts can
 * reuse it without booting the application database connection.
 */
export const CUSTOMER_DDL = `
    CREATE TABLE IF NOT EXISTS customers (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      public_id         TEXT NOT NULL UNIQUE,
      name              TEXT NOT NULL,
      phone             TEXT,
      email             TEXT,
      whatsapp          TEXT,
      location          TEXT,
      city              TEXT,
      country           TEXT DEFAULT 'RW',
      company           TEXT,
      source_type       TEXT NOT NULL DEFAULT 'unknown',
      source_review_status TEXT NOT NULL DEFAULT 'pending',
      source_approved_by TEXT,
      source_approved_at TEXT,
      showroom_help_required INTEGER NOT NULL DEFAULT 0,
      showroom_help_approved_by TEXT,
      showroom_help_approved_at TEXT,
      source_name       TEXT,
      referrer_name     TEXT,
      referrer_phone    TEXT,
      -- Immutable original attribution. NULL until the owner explicitly assigns
      -- it; never inferred from assignment history or activity_events.
      original_source_seller_employee_id INTEGER,
      -- Operational follow-up owner only. Changing this never changes the
      -- original source seller or the default commission beneficiary.
      current_relationship_owner_employee_id INTEGER,
      vehicle_interest  TEXT,
      budget_min        INTEGER,
      budget_max        INTEGER,
      status            TEXT NOT NULL DEFAULT 'active',
                        -- prospect|active|inactive|archived
      notes             TEXT,
      -- Normalized, advisory only: used to *suggest* near-duplicates on create,
      -- never to merge. There is deliberately NO unique index on it.
      name_key          TEXT NOT NULL,
      archived_at       TEXT,
      whatsapp_opt_in   INTEGER NOT NULL DEFAULT 0,
      whatsapp_opt_in_at TEXT,
      whatsapp_opt_in_source TEXT,
      whatsapp_opt_out_at TEXT,
      created_at        TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_customers_status ON customers (status);
    CREATE INDEX IF NOT EXISTS idx_customers_name ON customers (name);
    CREATE INDEX IF NOT EXISTS idx_customers_name_key ON customers (name_key);
    CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers (phone);
    CREATE INDEX IF NOT EXISTS idx_customers_original_source_seller ON customers (original_source_seller_employee_id);
    CREATE INDEX IF NOT EXISTS idx_customers_current_relationship_owner ON customers (current_relationship_owner_employee_id);
    -- NO UNIQUE INDEX ON (phone) OR (name_key). Deliberate: a shared name or even
    -- a shared phone number is a reason to review, never proof of identity (C24-C26).

    -- The Customer -> Lead link. One customer may have MANY leads (a returning
    -- buyer, a person who inquired about several vehicles), so this is its own
    -- table rather than a column on either side.
    --
    -- * Additive and reversible: unlinking deletes only this join row and never
    --   touches the lead itself.
    -- * No foreign key to leads: leads is a JSON-document table with no relational
    --   row to reference, so lead_id is a soft reference whose validity is checked
    --   by the repository against the live leads store at link time.
    -- * The unique index makes a double link impossible while leaving the pair
    --   re-linkable after an unlink.
    CREATE TABLE IF NOT EXISTS customer_leads (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id  INTEGER NOT NULL REFERENCES customers(id),
      lead_id      INTEGER NOT NULL,
      linked_at    TEXT NOT NULL DEFAULT (datetime('now')),
      linked_by    TEXT NOT NULL DEFAULT 'admin'
    );

    CREATE UNIQUE INDEX IF NOT EXISTS ux_customer_leads_pair
      ON customer_leads (customer_id, lead_id);
    CREATE INDEX IF NOT EXISTS idx_customer_leads_customer ON customer_leads (customer_id);
    CREATE INDEX IF NOT EXISTS idx_customer_leads_lead ON customer_leads (lead_id);

    -- Explicit WhatsApp consent audit trail (B3).
    CREATE TABLE IF NOT EXISTS customer_consent_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      channel     TEXT NOT NULL DEFAULT 'whatsapp',
      action      TEXT NOT NULL,
      source      TEXT,
      actor       TEXT,
      note        TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_customer_consent_events_customer ON customer_consent_events (customer_id, created_at);
`;

/**
 * Additive migrations for deployments that already created this table.
 *
 * Mirrors `CRM_ADDITIONS` / `CHARGING_ADDITIONS`: each entry is
 * [table, column, column DDL] so an existing database gains a new field without
 * a rewrite. The WhatsApp consent columns were added by 17H–17J and are present
 * in the base DDL as well, so a fresh database and an existing one converge.
 */
export const CUSTOMER_ADDITIONS: Array<[string, string, string]> = [
  ['customers', 'source_type', "TEXT NOT NULL DEFAULT 'unknown'"],
  ['customers', 'source_review_status', "TEXT NOT NULL DEFAULT 'pending'"],
  ['customers', 'source_approved_by', 'TEXT'],
  ['customers', 'source_approved_at', 'TEXT'],
  ['customers', 'showroom_help_required', 'INTEGER NOT NULL DEFAULT 0'],
  ['customers', 'showroom_help_approved_by', 'TEXT'],
  ['customers', 'showroom_help_approved_at', 'TEXT'],
  ['customers', 'source_name', 'TEXT'],
  ['customers', 'referrer_name', 'TEXT'],
  ['customers', 'referrer_phone', 'TEXT'],
  // Phase 2 additive, nullable, no default: existing rows stay unattributed.
  ['customers', 'original_source_seller_employee_id', 'INTEGER'],
  ['customers', 'current_relationship_owner_employee_id', 'INTEGER'],
  ['customers', 'vehicle_interest', 'TEXT'],
  ['customers', 'budget_min', 'INTEGER'],
  ['customers', 'budget_max', 'INTEGER'],
  ['customers', 'whatsapp_opt_in', 'INTEGER NOT NULL DEFAULT 0'],
  ['customers', 'whatsapp_opt_in_at', 'TEXT'],
  ['customers', 'whatsapp_opt_in_source', 'TEXT'],
  ['customers', 'whatsapp_opt_out_at', 'TEXT'],
];
