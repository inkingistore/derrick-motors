/** Durable message history for the official WhatsApp Business Cloud API inbox. */
export const WHATSAPP_DDL = `
  CREATE TABLE IF NOT EXISTS whatsapp_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wamid TEXT UNIQUE,
    phone TEXT NOT NULL,
    direction TEXT NOT NULL,
    message_type TEXT NOT NULL DEFAULT 'text',
    body TEXT NOT NULL,
    delivery_status TEXT NOT NULL DEFAULT 'received',
    customer_id INTEGER REFERENCES customers(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_phone_time ON whatsapp_messages(phone, created_at);
  CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_customer ON whatsapp_messages(customer_id, created_at);
`;
