/** Durable message history for the official WhatsApp Business Cloud API inbox. */
export const WHATSAPP_DDL = `
  CREATE TABLE IF NOT EXISTS whatsapp_conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    customer_id INTEGER REFERENCES customers(id),
    employee_id INTEGER REFERENCES employees(id),
    phone_number_id TEXT,
    customer_phone TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    handling_mode TEXT NOT NULL DEFAULT 'ai',
    handling_changed_by TEXT,
    handling_changed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    archived_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_whatsapp_conversations_customer ON whatsapp_conversations(customer_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_whatsapp_conversations_employee ON whatsapp_conversations(employee_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_whatsapp_conversations_number ON whatsapp_conversations(phone_number_id, updated_at DESC);

  CREATE TABLE IF NOT EXISTS whatsapp_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wamid TEXT UNIQUE,
    phone TEXT NOT NULL,
    direction TEXT NOT NULL,
    message_type TEXT NOT NULL DEFAULT 'text',
    body TEXT NOT NULL,
    delivery_status TEXT NOT NULL DEFAULT 'received',
    customer_id INTEGER REFERENCES customers(id),
    phone_number_id TEXT,
    employee_id INTEGER REFERENCES employees(id),
    conversation_id INTEGER REFERENCES whatsapp_conversations(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_phone_time ON whatsapp_messages(phone, created_at);
  CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_customer ON whatsapp_messages(customer_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_phone_number ON whatsapp_messages(phone_number_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_conversation ON whatsapp_messages(conversation_id, created_at);

  CREATE TABLE IF NOT EXISTS whatsapp_conversation_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES whatsapp_conversations(id),
    author_employee_id INTEGER,
    author_label TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_whatsapp_conversation_notes_conversation ON whatsapp_conversation_notes(conversation_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS employee_whatsapp_numbers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER REFERENCES employees(id),
    phone_number_id TEXT NOT NULL UNIQUE,
    waba_id TEXT,
    display_number TEXT NOT NULL,
    connection_status TEXT NOT NULL DEFAULT 'pending',
    verification_status TEXT NOT NULL DEFAULT 'unverified',
    connected_at TEXT,
    disconnected_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_employee_whatsapp_numbers_employee ON employee_whatsapp_numbers(employee_id);


  -- Durable, idempotent webhook inbox. The raw payload is stored before the
  -- Meta callback is acknowledged, so a serverless cold stop cannot discard it.
  CREATE TABLE IF NOT EXISTS whatsapp_webhook_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_key TEXT NOT NULL UNIQUE,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'QUEUED',
    attempts INTEGER NOT NULL DEFAULT 0,
    claimed_by TEXT,
    claimed_at TEXT,
    lease_expires_at TEXT,
    error_message TEXT,
    received_at TEXT NOT NULL DEFAULT (datetime('now')),
    processed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_whatsapp_webhook_events_status ON whatsapp_webhook_events(status, received_at);
  CREATE INDEX IF NOT EXISTS idx_whatsapp_webhook_events_lease ON whatsapp_webhook_events(status, lease_expires_at);


  CREATE TABLE IF NOT EXISTS whatsapp_manual_sends (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    idempotency_key TEXT NOT NULL UNIQUE,
    conversation_id INTEGER NOT NULL,
    employee_id INTEGER,
    phone_number_id TEXT NOT NULL,
    recipient_phone TEXT NOT NULL,
    message_type TEXT NOT NULL DEFAULT 'text',
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PROCESSING',
    wamid TEXT,
    error_message TEXT,
    reviewed_at TEXT,
    review_note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_whatsapp_manual_sends_status ON whatsapp_manual_sends(status, created_at);

  -- Durable fan-out log for the Inbox. Serverless instances cannot share an
  -- in-process EventEmitter, so every change is appended here and the SSE
  -- connection tails this table. Old rows are pruned by the webhook cron.
  CREATE TABLE IF NOT EXISTS whatsapp_inbox_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL,
    reason TEXT,
    conversation_id INTEGER,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_whatsapp_inbox_events_created ON whatsapp_inbox_events(created_at);
`;
