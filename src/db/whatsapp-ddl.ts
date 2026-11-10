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
    employee_id INTEGER NOT NULL REFERENCES employees(id),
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
`;
