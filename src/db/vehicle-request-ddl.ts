export const VEHICLE_REQUEST_DDL = `
  CREATE TABLE IF NOT EXISTS vehicle_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    make TEXT NOT NULL,
    model TEXT NOT NULL,
    preferred_year_min INTEGER,
    preferred_year_max INTEGER,
    vehicle_condition TEXT,
    budget_rwf INTEGER,
    currency TEXT NOT NULL DEFAULT 'RWF',
    preferred_location TEXT,
    battery_capacity_kwh TEXT,
    mileage_max_km INTEGER,
    additional_specs TEXT,
    admin_notes TEXT,
    status TEXT NOT NULL DEFAULT 'DRAFT',
    whatsapp_number_id INTEGER REFERENCES employee_whatsapp_numbers(id),
    whatsapp_template_name TEXT,
    whatsapp_template_language TEXT,
    whatsapp_template_parameters TEXT,
    created_by TEXT,
    archived_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_vehicle_requests_status ON vehicle_requests (status);
  CREATE INDEX IF NOT EXISTS idx_vehicle_requests_make_model ON vehicle_requests (make, model);

  CREATE TABLE IF NOT EXISTS vehicle_request_brokers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id INTEGER NOT NULL REFERENCES vehicle_requests(id),
    broker_customer_id INTEGER NOT NULL REFERENCES customers(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (request_id, broker_customer_id)
  );
  CREATE INDEX IF NOT EXISTS idx_vehicle_request_brokers_request ON vehicle_request_brokers (request_id);
  CREATE INDEX IF NOT EXISTS idx_vehicle_request_brokers_broker ON vehicle_request_brokers (broker_customer_id);

  CREATE TABLE IF NOT EXISTS vehicle_request_distributions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id INTEGER NOT NULL REFERENCES vehicle_requests(id),
    broker_customer_id INTEGER NOT NULL REFERENCES customers(id),
    phone_number_id TEXT NOT NULL,
    wamid TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING',
    error_message TEXT,
    skip_reason TEXT,
    retry_count INTEGER NOT NULL DEFAULT 0,
    next_retry_at TEXT,
    claimed_by TEXT,
    claimed_at TEXT,
    lease_expires_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    sent_at TEXT,
    delivered_at TEXT,
    read_at TEXT,
    failed_at TEXT,
    UNIQUE (request_id, broker_customer_id)
  );

  CREATE TABLE IF NOT EXISTS whatsapp_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'en',
    status TEXT NOT NULL DEFAULT 'PENDING',
    parameter_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (name, language)
  );
  CREATE INDEX IF NOT EXISTS idx_vrd_request ON vehicle_request_distributions (request_id, status);
  CREATE INDEX IF NOT EXISTS idx_vrd_wamid ON vehicle_request_distributions (wamid);
`;
