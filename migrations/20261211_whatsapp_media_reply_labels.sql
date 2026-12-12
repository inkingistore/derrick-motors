-- WhatsApp inbox: media metadata, reply-to context, and persistent labels.
-- Additive / idempotent. Safe to run on PostgreSQL before or after app boot.
-- The application also applies equivalent additive schema changes via ensureWhatsAppSchema().

ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS reply_to_wamid TEXT;
ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS reply_to_message_id INTEGER REFERENCES whatsapp_messages(id);
ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS reply_to_preview TEXT;
ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS media_id TEXT;
ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS media_mime_type TEXT;
ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS media_filename TEXT;
ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS media_size INTEGER;
ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS media_sha256 TEXT;
ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS media_storage_path TEXT;
ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS media_status TEXT;

CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_reply_to ON whatsapp_messages(reply_to_message_id);

CREATE TABLE IF NOT EXISTS whatsapp_labels (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT,
  created_by_employee_id INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_labels_name_unique ON whatsapp_labels(name);

CREATE TABLE IF NOT EXISTS whatsapp_conversation_labels (
  conversation_id INTEGER NOT NULL REFERENCES whatsapp_conversations(id) ON DELETE CASCADE,
  label_id INTEGER NOT NULL REFERENCES whatsapp_labels(id) ON DELETE CASCADE,
  assigned_by_employee_id INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (conversation_id, label_id)
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_conversation_labels_label ON whatsapp_conversation_labels(label_id);
CREATE INDEX IF NOT EXISTS idx_whatsapp_conversation_labels_conversation ON whatsapp_conversation_labels(conversation_id);
