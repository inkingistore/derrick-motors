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
  ['whatsapp_messages', 'wa_channel', "TEXT NOT NULL DEFAULT 'cloud_api'"],
  ['employee_whatsapp_numbers', 'cloud_api_registered', 'INTEGER NOT NULL DEFAULT 0'],
  ['employee_whatsapp_numbers', 'meta_access_token', 'TEXT'],
  ['employee_whatsapp_numbers', 'onboarding_state', "TEXT NOT NULL DEFAULT 'standalone_cloud_api'"],
  ['employee_whatsapp_numbers', 'coexistence_link_status', "TEXT NOT NULL DEFAULT 'not_applicable'"],
  ['employee_whatsapp_numbers', 'coexistence_meta_is_on_business_app', 'INTEGER'],
  ['employee_whatsapp_numbers', 'coexistence_platform_type', 'TEXT'],
  ['employee_whatsapp_numbers', 'coexistence_confirmed_at', 'TEXT'],
  ['employee_whatsapp_numbers', 'coexistence_last_lifecycle_event', 'TEXT'],
  ['employee_whatsapp_numbers', 'coexistence_last_lifecycle_at', 'TEXT'],
  ['employee_whatsapp_numbers', 'coexistence_sync_status', "TEXT NOT NULL DEFAULT 'not_requested'"],
  ['employee_whatsapp_numbers', 'coexistence_sync_error_code', 'TEXT'],
  ['employee_whatsapp_numbers', 'coexistence_sync_detail', 'TEXT'],
];

let registered = false;
export function ensureWhatsAppSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    // Run DDL first (creates tables). On older local SQLite DBs an index in the
    // DDL may reference a column added later by WHATSAPP_ADDITIONS; apply
    // additions then retry DDL so indexes can be created safely.
    //
    // PostgreSQL runs schema init inside a transaction; a failed statement aborts
    // the whole transaction. Use a savepoint so a recoverable DDL mismatch (e.g. an
    // index referencing a column that exists only as an addition on an older prod DB)
    // does not poison later column checks/additions.
    const runDdl = () => sql.exec(engineSql(sql.engine, WHATSAPP_DDL));
    const applyAdditions = async () => {
      for (const [table, column, ddl] of WHATSAPP_ADDITIONS) {
        const columns = await sql.columns(table);
        if (!columns.includes(column)) await sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
      }
    };

    try {
      if (sql.engine === 'postgres') await sql.exec('SAVEPOINT whatsapp_ddl');
      await runDdl();
      if (sql.engine === 'postgres') await sql.exec('RELEASE SAVEPOINT whatsapp_ddl');
    } catch (err) {
      if (sql.engine === 'postgres') {
        try { await sql.exec('ROLLBACK TO SAVEPOINT whatsapp_ddl'); } catch { /* tx already unusable */ }
      }
      console.warn('[WhatsApp schema] initial DDL pass failed, applying column additions then retrying:', (err as Error).message);
    }
    await applyAdditions();
    await runDdl();
    // Company-level/shared WhatsApp numbers do not belong to one employee.
    if (sql.engine === 'postgres') {
      try {
        await sql.exec('SAVEPOINT whatsapp_relax_employee');
        await sql.exec('ALTER TABLE employee_whatsapp_numbers ALTER COLUMN employee_id DROP NOT NULL');
        await sql.exec('RELEASE SAVEPOINT whatsapp_relax_employee');
      } catch (err) {
        try { await sql.exec('ROLLBACK TO SAVEPOINT whatsapp_relax_employee'); } catch { /* tx already unusable */ }
        console.warn('[WhatsApp schema] could not relax employee_id:', (err as Error).message);
      }
    }
  });
}
