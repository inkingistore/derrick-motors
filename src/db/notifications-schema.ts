import { sql } from './connection';
import { engineSql } from './driver';
import { NOTIFICATIONS_DDL, NOTIFICATION_WHATSAPP_DELIVERY_DDL } from './notifications-ddl';

let registered = false;
export function ensureNotificationsSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    await sql.exec(engineSql(sql.engine, NOTIFICATIONS_DDL));
    await sql.exec(engineSql(sql.engine, NOTIFICATION_WHATSAPP_DELIVERY_DDL));
  });
}
