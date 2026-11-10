import { sql } from './connection';
import { engineSql } from './driver';
import { WHATSAPP_DDL } from './whatsapp-ddl';

let registered = false;
export function ensureWhatsAppSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => { await sql.exec(engineSql(sql.engine, WHATSAPP_DDL)); });
}
