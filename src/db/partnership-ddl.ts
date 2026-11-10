/** Additive showroom partnership and customer referral schema. */
export const PARTNERSHIP_DDL = `
  CREATE TABLE IF NOT EXISTS showroom_partnerships (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    dealer_id INTEGER NOT NULL REFERENCES dealers(id),
    status TEXT NOT NULL DEFAULT 'pending',
    partner_share_pct INTEGER NOT NULL DEFAULT 20,
    protection_days INTEGER,
    agreement_reference TEXT,
    agreement_notes TEXT,
    accepted_at TEXT,
    accepted_by TEXT,
    archived_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ux_showroom_partnership_active_dealer ON showroom_partnerships(dealer_id) WHERE status IN ('pending','active','suspended');
  CREATE INDEX IF NOT EXISTS idx_showroom_partnership_status ON showroom_partnerships(status);

  CREATE TABLE IF NOT EXISTS customer_referrals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    customer_id INTEGER NOT NULL REFERENCES customers(id),
    dealer_id INTEGER NOT NULL REFERENCES dealers(id),
    partnership_id INTEGER NOT NULL REFERENCES showroom_partnerships(id),
    status TEXT NOT NULL DEFAULT 'sent',
    referral_code TEXT NOT NULL UNIQUE,
    sent_at TEXT NOT NULL DEFAULT (datetime('now')),
    sent_by TEXT NOT NULL,
    owner_approved_by TEXT NOT NULL,
    owner_approved_at TEXT NOT NULL,
    accepted_at TEXT,
    visit_confirmed_at TEXT,
    purchase_confirmed_at TEXT,
    confirmation_note TEXT,
    vehicle_interest TEXT,
    quoted_price_rwf INTEGER,
    protection_expires_at TEXT,
    archived_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_customer_referrals_customer ON customer_referrals(customer_id);
  CREATE INDEX IF NOT EXISTS idx_customer_referrals_dealer ON customer_referrals(dealer_id);
  CREATE INDEX IF NOT EXISTS idx_customer_referrals_status ON customer_referrals(status);
`;
