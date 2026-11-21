/** Additive finance ledger for brokerage commissions and referral rewards. */
export const FINANCE_DDL = `
  CREATE TABLE IF NOT EXISTS commission_cases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    customer_id INTEGER NOT NULL REFERENCES customers(id),
    referral_id INTEGER REFERENCES customer_referrals(id),
  loan_id INTEGER REFERENCES loan_applications(id),
    dealer_id INTEGER REFERENCES dealers(id),
    status TEXT NOT NULL DEFAULT 'expected',
    vehicle_description TEXT NOT NULL,
    sale_price_rwf INTEGER,
    expected_commission_rwf INTEGER,
    partner_share_pct INTEGER NOT NULL DEFAULT 0,
    referrer_reward_pct INTEGER NOT NULL DEFAULT 0,
    referrer_compensation_type TEXT NOT NULL DEFAULT 'none',
    referrer_share_pct INTEGER,
    referrer_fixed_rwf INTEGER,
    referrer_agreement_note TEXT,
    owner_approved_by TEXT,
    owner_approved_at TEXT,
    referrer_name TEXT,
    referrer_phone TEXT,
    sale_confirmed_at TEXT,
    notes TEXT,
    archived_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_commission_cases_customer ON commission_cases(customer_id);
  CREATE INDEX IF NOT EXISTS idx_commission_cases_status ON commission_cases(status);
  CREATE INDEX IF NOT EXISTS idx_commission_cases_referral ON commission_cases(referral_id);

  CREATE TABLE IF NOT EXISTS commission_receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    case_id INTEGER NOT NULL REFERENCES commission_cases(id),
    amount_rwf INTEGER NOT NULL,
    received_at TEXT NOT NULL,
    payment_reference TEXT NOT NULL,
    received_from TEXT,
    evidence_note TEXT,
    recorded_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(case_id, payment_reference)
  );
  CREATE INDEX IF NOT EXISTS idx_commission_receipts_case ON commission_receipts(case_id);

  CREATE TABLE IF NOT EXISTS commission_payouts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    case_id INTEGER NOT NULL REFERENCES commission_cases(id),
    receipt_id INTEGER NOT NULL REFERENCES commission_receipts(id),
    payout_type TEXT NOT NULL,
    recipient_name TEXT NOT NULL,
    recipient_phone TEXT,
    amount_rwf INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    approved_by TEXT,
    paid_at TEXT,
    payment_reference TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(receipt_id, payout_type)
  );
  CREATE INDEX IF NOT EXISTS idx_commission_payouts_status ON commission_payouts(status);
  CREATE INDEX IF NOT EXISTS idx_commission_payouts_case ON commission_payouts(case_id);
`;

/** Customer financing applications. Documents are metadata only; files belong in private storage. */
export const LOAN_DDL = `
  CREATE TABLE IF NOT EXISTS loan_applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    customer_id INTEGER NOT NULL REFERENCES customers(id),
    vehicle_description TEXT NOT NULL,
    bank_name TEXT NOT NULL,
    bank_contact_name TEXT,
    bank_contact_phone TEXT,
    requested_amount_rwf INTEGER NOT NULL,
    deposit_amount_rwf INTEGER,
    term_months INTEGER,
    status TEXT NOT NULL DEFAULT 'draft',
    submitted_at TEXT,
    decision_at TEXT,
    approved_amount_rwf INTEGER,
    rejection_reason TEXT,
    next_followup_at TEXT,
    assigned_employee_id INTEGER,
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    archived_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_loan_applications_customer ON loan_applications(customer_id);
  CREATE INDEX IF NOT EXISTS idx_loan_applications_status ON loan_applications(status);
  CREATE INDEX IF NOT EXISTS idx_loan_applications_followup ON loan_applications(next_followup_at);
  CREATE TABLE IF NOT EXISTS loan_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    loan_id INTEGER NOT NULL REFERENCES loan_applications(id),
    document_type TEXT NOT NULL,
    storage_key TEXT,
    status TEXT NOT NULL DEFAULT 'requested',
    received_at TEXT,
    notes TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_loan_documents_loan ON loan_documents(loan_id);
`;
