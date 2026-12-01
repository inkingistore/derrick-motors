import { sql } from './connection';
import { engineSql } from './driver';
import { WHATSAPP_DDL } from './whatsapp-ddl';

export const WHATSAPP_ADDITIONS: Array<[string, string, string]> = [
  ['whatsapp_messages', 'phone_number_id', 'TEXT'],
  ['whatsapp_messages', 'employee_id', 'INTEGER'],
  ['whatsapp_messages', 'conversation_id', 'INTEGER'],
  ['whatsapp_conversations', 'handling_mode', "TEXT NOT NULL DEFAULT 'ai'"],
  ['whatsapp_conversations', 'handling_changed_by', 'TEXT'],
  ['whatsapp_conversations', 'handling_changed_at', 'TEXT'],
  ['whatsapp_conversations', 'last_read_at', 'TEXT'],
];

let registered = false;
export function ensureWhatsAppSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    await sql.exec(engineSql(sql.engine, WHATSAPP_DDL));
    for (const [table, column, ddl] of WHATSAPP_ADDITIONS) {
      const columns = await sql.columns(table);
      if (!columns.includes(column)) await sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    }
    // Company-level/shared WhatsApp numbers do not belong to one employee.
    if (sql.engine === 'postgres') {
      try { await sql.exec('ALTER TABLE employee_whatsapp_numbers ALTER COLUMN employee_id DROP NOT NULL'); } catch (err) { console.warn('[WhatsApp schema] could not relax employee_id:', (err as Error).message); }
    }
  });
}
