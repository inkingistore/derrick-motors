import { sql } from './connection';
import { engineSql } from './driver';
import { WHATSAPP_DDL } from './whatsapp-ddl';

export const WHATSAPP_ADDITIONS: Array<[string, string, string]> = [
  ['whatsapp_messages', 'phone_number_id', 'TEXT'],
  ['whatsapp_messages', 'employee_id', 'INTEGER'],
  ['whatsapp_messages', 'conversation_id', 'INTEGER'],
  ['whatsapp_messages', 'reply_to_wamid', 'TEXT'],
  ['whatsapp_messages', 'reply_to_message_id', 'INTEGER'],
  ['whatsapp_messages', 'reply_to_preview', 'TEXT'],
  ['whatsapp_messages', 'media_id', 'TEXT'],
  ['whatsapp_messages', 'media_mime_type', 'TEXT'],
  ['whatsapp_messages', 'media_filename', 'TEXT'],
  ['whatsapp_messages', 'media_size', 'INTEGER'],
  ['whatsapp_messages', 'media_sha256', 'TEXT'],
  ['whatsapp_messages', 'media_storage_path', 'TEXT'],
  ['whatsapp_messages', 'media_status', 'TEXT'],
  ['whatsapp_conversations', 'handling_mode', "TEXT NOT NULL DEFAULT 'ai'"],
  ['whatsapp_conversations', 'handling_changed_by', 'TEXT'],
  ['whatsapp_conversations', 'handling_changed_at', 'TEXT'],
  ['whatsapp_conversations', 'last_read_at', 'TEXT'],
  ['employee_whatsapp_numbers', 'cloud_api_registered', 'INTEGER NOT NULL DEFAULT 0'],
  ['employee_whatsapp_numbers', 'meta_access_token', 'TEXT'],
];

let registered = false;
export function ensureWhatsAppSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    // Run DDL first (creates tables). On older local SQLite DBs an index in the
    // DDL may reference a column added later by WHATSAPP_ADDITIONS; apply
    // additions then retry DDL so indexes can be created safely.
    try {
      await sql.exec(engineSql(sql.engine, WHATSAPP_DDL));
    } catch (err) {
      console.warn('[WhatsApp schema] initial DDL pass failed, applying column additions then retrying:', (err as Error).message);
    }
    for (const [table, column, ddl] of WHATSAPP_ADDITIONS) {
      const columns = await sql.columns(table);
      if (!columns.includes(column)) await sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    }
    await sql.exec(engineSql(sql.engine, WHATSAPP_DDL));
    // Company-level/shared WhatsApp numbers do not belong to one employee.
    if (sql.engine === 'postgres') {
      try { await sql.exec('ALTER TABLE employee_whatsapp_numbers ALTER COLUMN employee_id DROP NOT NULL'); } catch (err) { console.warn('[WhatsApp schema] could not relax employee_id:', (err as Error).message); }
    }
  });
}
