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
    reply_to_wamid TEXT,
    reply_to_message_id INTEGER REFERENCES whatsapp_messages(id),
    reply_to_preview TEXT,
    media_id TEXT,
    media_mime_type TEXT,
    media_filename TEXT,
    media_size INTEGER,
    media_sha256 TEXT,
    media_storage_path TEXT,
    media_status TEXT,
    wa_channel TEXT NOT NULL DEFAULT 'cloud_api',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_phone_time ON whatsapp_messages(phone, created_at);
  CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_customer ON whatsapp_messages(customer_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_phone_number ON whatsapp_messages(phone_number_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_conversation ON whatsapp_messages(conversation_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_reply_to ON whatsapp_messages(reply_to_message_id);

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
    cloud_api_registered INTEGER NOT NULL DEFAULT 0,
    meta_access_token TEXT,
    onboarding_state TEXT NOT NULL DEFAULT 'standalone_cloud_api',
    coexistence_link_status TEXT NOT NULL DEFAULT 'not_applicable',
    coexistence_meta_is_on_business_app INTEGER,
    coexistence_platform_type TEXT,
    coexistence_confirmed_at TEXT,
    coexistence_last_lifecycle_event TEXT,
    coexistence_last_lifecycle_at TEXT,
    coexistence_sync_status TEXT NOT NULL DEFAULT 'not_requested',
    coexistence_sync_error_code TEXT,
    coexistence_sync_detail TEXT,
    connected_at TEXT,
    disconnected_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_employee_whatsapp_numbers_employee ON employee_whatsapp_numbers(employee_id);

  -- Phase 1 contact-sync groundwork. Stores only opaque Meta identifiers for
  -- coexistence contacts; no phone book contents or message bodies are stored.
  CREATE TABLE IF NOT EXISTS whatsapp_business_app_contacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    phone_number_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    parent_user_id TEXT,
    wa_id TEXT,
    action TEXT NOT NULL DEFAULT 'add',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(phone_number_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_wa_business_app_contacts_phone ON whatsapp_business_app_contacts(phone_number_id, updated_at DESC);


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

  -- Phase 1.2: atomic inbound WAMID reservation. Inserted before any side effect.
  CREATE TABLE IF NOT EXISTS whatsapp_inbound_reservations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wamid TEXT NOT NULL UNIQUE,
    webhook_event_id INTEGER NOT NULL REFERENCES whatsapp_webhook_events(id),
    entry_index INTEGER NOT NULL DEFAULT 0,
    change_index INTEGER NOT NULL DEFAULT 0,
    message_index INTEGER NOT NULL DEFAULT 0,
    phone_number_id TEXT NOT NULL,
    employee_id INTEGER,
    customer_phone TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'RESERVED',
    owner_worker_id TEXT,
    lease_expires_at TEXT,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_error_code TEXT,
    side_effects_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_wa_inbound_res_status_lease ON whatsapp_inbound_reservations(status, lease_expires_at);
  CREATE INDEX IF NOT EXISTS idx_wa_inbound_res_event ON whatsapp_inbound_reservations(webhook_event_id);

  -- Phase 1.2: per-change/per-message durable processing result.
  CREATE TABLE IF NOT EXISTS whatsapp_webhook_change_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    webhook_event_id INTEGER NOT NULL REFERENCES whatsapp_webhook_events(id),
    unit_key TEXT NOT NULL,
    unit_kind TEXT NOT NULL,
    phone_number_id TEXT,
    wamid TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING',
    reason_code TEXT,
    reservation_wamid TEXT,
    outbound_intent_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(webhook_event_id, unit_key)
  );
  CREATE INDEX IF NOT EXISTS idx_wa_change_results_event_status ON whatsapp_webhook_change_results(webhook_event_id, status);

  -- Phase 1.2: outbound send intent ledger. Mandatory for all Meta sends.
  CREATE TABLE IF NOT EXISTS whatsapp_outbound_intents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    idempotency_key TEXT NOT NULL UNIQUE,
    source_kind TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    conversation_id INTEGER,
    phone_number_id TEXT NOT NULL,
    employee_id INTEGER,
    to_phone TEXT NOT NULL,
    message_kind TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING',
    provider_message_id TEXT,
    provider_response_json TEXT,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_error_code TEXT,
    owner_review_status TEXT NOT NULL DEFAULT 'none',
    owner_reviewed_by TEXT,
    owner_review_note TEXT,
    owner_reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    sent_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_wa_outbound_intents_status ON whatsapp_outbound_intents(status, updated_at);
  CREATE INDEX IF NOT EXISTS idx_wa_outbound_intents_phone ON whatsapp_outbound_intents(phone_number_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_wa_outbound_intents_source ON whatsapp_outbound_intents(source_kind, source_ref);

  -- Append-only audit trail for owner reconciliation decisions.
  CREATE TABLE IF NOT EXISTS whatsapp_outbound_reconciliation_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    outbound_intent_id INTEGER NOT NULL REFERENCES whatsapp_outbound_intents(id),
    actor_employee_id INTEGER,
    actor_label TEXT NOT NULL,
    action TEXT NOT NULL,
    from_status TEXT,
    to_status TEXT,
    reason TEXT,
    evidence_ref TEXT,
    provider_message_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_wa_outbound_recon_audit_intent ON whatsapp_outbound_reconciliation_audit(outbound_intent_id, created_at);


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

  CREATE TABLE IF NOT EXISTS whatsapp_labels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    color TEXT,
    created_by_employee_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_labels_name_unique ON whatsapp_labels(name);

  CREATE TABLE IF NOT EXISTS whatsapp_conversation_labels (
    conversation_id INTEGER NOT NULL REFERENCES whatsapp_conversations(id) ON DELETE CASCADE,
    label_id INTEGER NOT NULL REFERENCES whatsapp_labels(id) ON DELETE CASCADE,
    assigned_by_employee_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (conversation_id, label_id)
  );
  CREATE INDEX IF NOT EXISTS idx_whatsapp_conversation_labels_label ON whatsapp_conversation_labels(label_id);
  CREATE INDEX IF NOT EXISTS idx_whatsapp_conversation_labels_conversation ON whatsapp_conversation_labels(conversation_id);
`;
