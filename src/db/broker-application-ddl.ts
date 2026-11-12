export const BROKER_APPLICATION_DDL = `
  CREATE TABLE IF NOT EXISTS broker_applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    phone TEXT NOT NULL,
    customer_id INTEGER REFERENCES customers(id),
    full_name TEXT,
    location TEXT,
    vehicle_categories TEXT,
    vehicle_brands TEXT,
    alternative_phone TEXT,
    registration_step TEXT NOT NULL DEFAULT 'started',
    status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    source_phone_number_id TEXT,
    conversation_id INTEGER,
    submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
    reviewed_at TEXT,
    reviewed_by TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_broker_applications_status ON broker_applications (status);
  CREATE INDEX IF NOT EXISTS idx_broker_applications_phone ON broker_applications (phone);

  CREATE TABLE IF NOT EXISTS customer_roles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL REFERENCES customers(id),
    role TEXT NOT NULL,
    granted_by TEXT,
    granted_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (customer_id, role)
  );
  CREATE INDEX IF NOT EXISTS idx_customer_roles_customer ON customer_roles (customer_id);
  CREATE INDEX IF NOT EXISTS idx_customer_roles_role ON customer_roles (role);
`;
