/**
 * Contract Management System schema (Phase 1).
 *
 * Additive only: creates new tables only. Never touches cars, leads, commission_*,
 * customers, physical_vehicles, dealers, loan_applications or any existing table.
 *
 * Written in SQLite flavour and translated for Postgres by engineSql(), so local
 * dev (SQLite) and production (Supabase) share one definition.
 *
 * Deletion behaviour: every foreign key is RESTRICT. Archival (archived_at) is
 * the normal removal path; hard deletion is blocked when children exist.
 *
 * Circular references (contracts <-> contract_versions) are avoided by making
 * contracts.current_version_id / approved_version_id SOFT references (no FK),
 * validated in application code. contract_versions.contract_id is the hard FK.
 */
export const CONTRACT_DDL = `
  CREATE TABLE IF NOT EXISTS contract_sequences (
    name TEXT PRIMARY KEY,
    next_value INTEGER NOT NULL DEFAULT 1
  );
  INSERT INTO contract_sequences (name, next_value) SELECT 'contract', 1
    WHERE NOT EXISTS (SELECT 1 FROM contract_sequences WHERE name = 'contract');

  CREATE TABLE IF NOT EXISTS contracts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    customer_id INTEGER NOT NULL REFERENCES customers(id),
    physical_vehicle_id INTEGER REFERENCES physical_vehicles(id),
    dealer_id INTEGER REFERENCES dealers(id),
    loan_application_id INTEGER REFERENCES loan_applications(id),
    contract_reference TEXT NOT NULL UNIQUE,
    contract_type TEXT NOT NULL DEFAULT 'installment_sale',
    status TEXT NOT NULL DEFAULT 'draft',
    language_primary TEXT NOT NULL DEFAULT 'en',
    agreed_price_rwf INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'RWF',
    deposit_rwf INTEGER NOT NULL DEFAULT 0,
    term_months INTEGER,
    start_date TEXT,
    end_date TEXT,
    current_version_id INTEGER,
    approved_version_id INTEGER,
    owner_review_required INTEGER NOT NULL DEFAULT 0,
    owner_review_reason TEXT,
    owner_review_raised_at TEXT,
    created_by TEXT NOT NULL,
    approved_by TEXT,
    approved_at TEXT,
    archived_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_contracts_customer ON contracts (customer_id);
  CREATE INDEX IF NOT EXISTS idx_contracts_customer_status ON contracts (customer_id, status);
  CREATE INDEX IF NOT EXISTS idx_contracts_vehicle ON contracts (physical_vehicle_id);
  CREATE INDEX IF NOT EXISTS idx_contracts_vehicle_status ON contracts (physical_vehicle_id, status);
  CREATE INDEX IF NOT EXISTS idx_contracts_status ON contracts (status);
  CREATE INDEX IF NOT EXISTS idx_contracts_reference ON contracts (contract_reference);
  CREATE INDEX IF NOT EXISTS idx_contracts_current_version ON contracts (current_version_id);
  CREATE INDEX IF NOT EXISTS idx_contracts_approved_version ON contracts (approved_version_id);

  CREATE TABLE IF NOT EXISTS contract_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    contract_id INTEGER NOT NULL REFERENCES contracts(id),
    version_number INTEGER NOT NULL,
    content_hash TEXT NOT NULL,
    terms_json TEXT NOT NULL,
    custom_rules_json TEXT,
    language_set TEXT NOT NULL DEFAULT 'en+rw',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    approved_by TEXT,
    approved_at TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    superseded_by_id INTEGER REFERENCES contract_versions(id)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ux_contract_versions_number ON contract_versions (contract_id, version_number);
  CREATE INDEX IF NOT EXISTS idx_contract_versions_contract ON contract_versions (contract_id);
  CREATE INDEX IF NOT EXISTS idx_contract_versions_status ON contract_versions (status);

  CREATE TABLE IF NOT EXISTS contract_installments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    contract_id INTEGER NOT NULL REFERENCES contracts(id),
    sequence INTEGER NOT NULL,
    installment_type TEXT NOT NULL DEFAULT 'installment',
    due_date TEXT NOT NULL,
    amount_rwf INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'scheduled',
    waived_reason TEXT,
    waived_by TEXT,
    waived_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ux_contract_installments_seq ON contract_installments (contract_id, sequence);
  CREATE INDEX IF NOT EXISTS idx_contract_installments_contract ON contract_installments (contract_id);
  CREATE INDEX IF NOT EXISTS idx_contract_installments_contract_due ON contract_installments (contract_id, due_date);
  CREATE INDEX IF NOT EXISTS idx_contract_installments_status ON contract_installments (status);

  CREATE TABLE IF NOT EXISTS contract_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    contract_id INTEGER NOT NULL REFERENCES contracts(id),
    amount_rwf INTEGER NOT NULL,
    received_at TEXT NOT NULL,
    payment_reference TEXT NOT NULL,
    received_from TEXT,
    payment_method TEXT,
    evidence_note TEXT,
    recorded_by TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'recorded',
    reversed_at TEXT,
    reversal_reason TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ux_contract_payments_ref ON contract_payments (contract_id, payment_reference);
  CREATE INDEX IF NOT EXISTS idx_contract_payments_contract ON contract_payments (contract_id);
  CREATE INDEX IF NOT EXISTS idx_contract_payments_contract_received ON contract_payments (contract_id, received_at);
  CREATE INDEX IF NOT EXISTS idx_contract_payments_status ON contract_payments (status);

  CREATE TABLE IF NOT EXISTS contract_payment_allocations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    contract_id INTEGER NOT NULL REFERENCES contracts(id),
    payment_id INTEGER NOT NULL REFERENCES contract_payments(id),
    installment_id INTEGER NOT NULL REFERENCES contract_installments(id),
    allocated_amount_rwf INTEGER NOT NULL,
    allocated_by TEXT NOT NULL,
    allocated_at TEXT NOT NULL DEFAULT (datetime('now')),
    status TEXT NOT NULL DEFAULT 'active',
    reversed_at TEXT,
    reversal_reason TEXT,
    reversed_by TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ux_cpa_active_pair ON contract_payment_allocations (payment_id, installment_id) WHERE status = 'active';
  CREATE INDEX IF NOT EXISTS idx_cpa_contract ON contract_payment_allocations (contract_id);
  CREATE INDEX IF NOT EXISTS idx_cpa_payment ON contract_payment_allocations (payment_id);
  CREATE INDEX IF NOT EXISTS idx_cpa_installment ON contract_payment_allocations (installment_id);
  CREATE INDEX IF NOT EXISTS idx_cpa_status ON contract_payment_allocations (status);

  CREATE TABLE IF NOT EXISTS contract_payment_reversals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    contract_id INTEGER NOT NULL REFERENCES contracts(id),
    payment_id INTEGER NOT NULL REFERENCES contract_payments(id),
    reversal_type TEXT NOT NULL,
    amount_rwf INTEGER NOT NULL,
    reason TEXT NOT NULL,
    reversed_by TEXT NOT NULL,
    reversed_at TEXT NOT NULL DEFAULT (datetime('now')),
    evidence_note TEXT,
    status TEXT NOT NULL DEFAULT 'recorded'
  );
  CREATE INDEX IF NOT EXISTS idx_cpr_contract ON contract_payment_reversals (contract_id);
  CREATE INDEX IF NOT EXISTS idx_cpr_payment ON contract_payment_reversals (payment_id);

  CREATE TABLE IF NOT EXISTS contract_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    contract_id INTEGER NOT NULL REFERENCES contracts(id),
    contract_version_id INTEGER NOT NULL REFERENCES contract_versions(id),
    language TEXT NOT NULL,
    document_type TEXT NOT NULL,
    storage_key TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    issued_at TEXT,
    signed_at TEXT,
    signed_by TEXT,
    verified_by TEXT,
    verified_at TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ux_contract_documents_copy ON contract_documents (contract_id, contract_version_id, language);
  CREATE INDEX IF NOT EXISTS idx_contract_documents_contract ON contract_documents (contract_id);
  CREATE INDEX IF NOT EXISTS idx_contract_documents_version ON contract_documents (contract_version_id);
  CREATE INDEX IF NOT EXISTS idx_contract_documents_language ON contract_documents (language);

  CREATE TABLE IF NOT EXISTS contract_approval_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    contract_id INTEGER NOT NULL REFERENCES contracts(id),
    contract_version_id INTEGER REFERENCES contract_versions(id),
    action TEXT NOT NULL,
    actor TEXT NOT NULL,
    occurred_at TEXT NOT NULL DEFAULT (datetime('now')),
    note TEXT,
    detail_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_cah_contract ON contract_approval_history (contract_id);
  CREATE INDEX IF NOT EXISTS idx_cah_action ON contract_approval_history (action);
  CREATE INDEX IF NOT EXISTS idx_cah_occurred ON contract_approval_history (occurred_at);

  CREATE TABLE IF NOT EXISTS contract_ownership_transfers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    contract_id INTEGER NOT NULL REFERENCES contracts(id),
    physical_vehicle_id INTEGER NOT NULL REFERENCES physical_vehicles(id),
    registered_owner_type TEXT NOT NULL,
    registered_owner_name TEXT NOT NULL,
    registered_owner_id_type TEXT,
    registered_owner_id_number TEXT,
    registered_owner_phone TEXT,
    registered_owner_address TEXT,
    intended_new_owner_customer_id INTEGER REFERENCES customers(id),
    intended_new_owner_name TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    initiated_by TEXT NOT NULL,
    initiated_at TEXT NOT NULL DEFAULT (datetime('now')),
    authorization_storage_key TEXT,
    undertaking_storage_key TEXT,
    evidence_storage_keys TEXT,
    verified_by TEXT,
    verified_at TEXT,
    verification_note TEXT,
    responsible_person TEXT,
    completion_date TEXT,
    cancellation_reason TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_cot_contract ON contract_ownership_transfers (contract_id);
  CREATE INDEX IF NOT EXISTS idx_cot_vehicle ON contract_ownership_transfers (physical_vehicle_id);
  CREATE INDEX IF NOT EXISTS idx_cot_status ON contract_ownership_transfers (status);

  CREATE TABLE IF NOT EXISTS contract_commission_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    contract_id INTEGER NOT NULL REFERENCES contracts(id),
    commission_case_id INTEGER NOT NULL REFERENCES commission_cases(id),
    linked_by TEXT NOT NULL,
    linked_at TEXT NOT NULL DEFAULT (datetime('now')),
    note TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ux_cc_links_pair ON contract_commission_links (contract_id, commission_case_id);
  CREATE INDEX IF NOT EXISTS idx_cc_links_contract ON contract_commission_links (contract_id);
  CREATE INDEX IF NOT EXISTS idx_cc_links_case ON contract_commission_links (commission_case_id);
`;

export const CONTRACT_ADDITIONS: Array<[string, string, string]> = [];
export const CONTRACT_TABLES = [
  'contract_sequences',
  'contracts',
  'contract_versions',
  'contract_installments',
  'contract_payments',
  'contract_payment_allocations',
  'contract_payment_reversals',
  'contract_documents',
  'contract_approval_history',
  'contract_ownership_transfers',
  'contract_commission_links',
];