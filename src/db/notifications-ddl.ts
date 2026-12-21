/** Durable, per-recipient notification centre and employee delivery preferences. */
export const NOTIFICATIONS_DDL = `
  CREATE TABLE IF NOT EXISTS admin_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipient_type TEXT NOT NULL CHECK (recipient_type IN ('owner','employee')),
    recipient_id TEXT NOT NULL,
    event_key TEXT NOT NULL,
    event_type TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    resource_type TEXT,
    resource_id TEXT,
    required_permission TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    read_at TEXT,
    UNIQUE(recipient_type, recipient_id, event_key)
  );
  CREATE INDEX IF NOT EXISTS idx_admin_notifications_recipient ON admin_notifications(recipient_type, recipient_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_admin_notifications_unread ON admin_notifications(recipient_type, recipient_id, read_at, id DESC);

  CREATE TABLE IF NOT EXISTS employee_notification_preferences (
    employee_id INTEGER PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
    whatsapp_enabled INTEGER NOT NULL DEFAULT 0,
    whatsapp_consent_at TEXT,
    whatsapp_consent_source TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`;

// Durable WhatsApp delivery ledger for employee notification messages.
export const NOTIFICATION_WHATSAPP_DELIVERY_DDL = `
  CREATE TABLE IF NOT EXISTS employee_notification_whatsapp_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    notification_id INTEGER NOT NULL REFERENCES admin_notifications(id) ON DELETE CASCADE,
    employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    recipient_phone TEXT NOT NULL,
    sender_phone_number_id TEXT,
    template_name TEXT,
    template_language TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING',
    attempt_count INTEGER NOT NULL DEFAULT 0,
    next_attempt_at_ms INTEGER NOT NULL DEFAULT 0,
    provider_message_id TEXT,
    last_error_code TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    sent_at TEXT,
    delivered_at TEXT,
    read_at TEXT,
    UNIQUE(notification_id, employee_id)
  );
  CREATE INDEX IF NOT EXISTS idx_employee_notification_wa_due ON employee_notification_whatsapp_deliveries(status, next_attempt_at_ms, id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_employee_notification_wa_wamid ON employee_notification_whatsapp_deliveries(provider_message_id) WHERE provider_message_id IS NOT NULL;
`;
