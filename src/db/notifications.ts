import { sql } from './connection';

export interface AdminNotification {
  id: number; eventKey: string; eventType: string; title: string; message: string;
  resourceType: string | null; resourceId: string | null; metadata: Record<string, unknown>;
  createdAt: string; readAt: string | null;
}
type Row = { id:number; event_key:string; event_type:string; title:string; message:string; resource_type:string|null; resource_id:string|null; metadata:string; created_at:string; read_at:string|null };
function shape(row: Row): AdminNotification {
  let metadata: Record<string, unknown> = {};
  try { const parsed = JSON.parse(row.metadata || '{}'); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) metadata = parsed; } catch { /* fail closed */ }
  return { id:Number(row.id), eventKey:row.event_key, eventType:row.event_type, title:row.title, message:row.message, resourceType:row.resource_type, resourceId:row.resource_id, metadata, createdAt:row.created_at, readAt:row.read_at };
}

export const notifications = {
  async create(input: { recipientType:'owner'|'employee'; recipientId:string; eventKey:string; eventType:string; title:string; message:string; resourceType?:string|null; resourceId?:string|null; requiredPermission?:string|null; metadata?:Record<string,unknown> }): Promise<AdminNotification> {
    await sql.run(`INSERT INTO admin_notifications (recipient_type,recipient_id,event_key,event_type,title,message,resource_type,resource_id,required_permission,metadata) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(recipient_type,recipient_id,event_key) DO NOTHING`, [input.recipientType,input.recipientId,input.eventKey,input.eventType,input.title,input.message,input.resourceType??null,input.resourceId??null,input.requiredPermission??null,JSON.stringify(input.metadata??{})]);
    const row = await sql.get<Row>('SELECT * FROM admin_notifications WHERE recipient_type=? AND recipient_id=? AND event_key=?',[input.recipientType,input.recipientId,input.eventKey]);
    if (!row) throw new Error('NOTIFICATION_PERSIST_FAILED');
    return shape(row);
  },
  async getById(id:number): Promise<AdminNotification|null> {
    const row=await sql.get<Row>('SELECT * FROM admin_notifications WHERE id=?',[id]); return row?shape(row):null;
  },
  async list(recipientType:'owner'|'employee', recipientId:string, options:{afterId?:number; limit?:number; unreadOnly?:boolean} = {}): Promise<AdminNotification[]> {
    const limit = Math.min(Math.max(Number(options.limit)||30,1),100);
    const afterId = Math.max(Number(options.afterId)||0,0);
    const where = ['recipient_type=?','recipient_id=?','id>?'];
    const params: any[] = [recipientType,recipientId,afterId];
    if (options.unreadOnly) where.push('read_at IS NULL');
    const rows = await sql.all<Row>(`SELECT * FROM admin_notifications WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`,[...params,limit]);
    return rows.map(shape);
  },
  async after(recipientType:'owner'|'employee', recipientId:string, afterId:number, limit=50): Promise<AdminNotification[]> {
    const safeLimit = Math.min(Math.max(Number(limit)||50,1),100);
    const rows = await sql.all<Row>('SELECT * FROM admin_notifications WHERE recipient_type=? AND recipient_id=? AND id>? ORDER BY id ASC LIMIT ?',[recipientType,recipientId,Math.max(Number(afterId)||0,0),safeLimit]);
    return rows.map(shape);
  },
  async latestId(recipientType:'owner'|'employee', recipientId:string): Promise<number> {
    const row = await sql.get<{id:number|null}>('SELECT MAX(id) AS id FROM admin_notifications WHERE recipient_type=? AND recipient_id=?',[recipientType,recipientId]);
    return row?.id == null ? 0 : Number(row.id);
  },
  async unreadCount(recipientType:'owner'|'employee', recipientId:string): Promise<number> {
    const row = await sql.get<{count:number}>('SELECT COUNT(*) AS count FROM admin_notifications WHERE recipient_type=? AND recipient_id=? AND read_at IS NULL',[recipientType,recipientId]);
    return Number(row?.count||0);
  },
  async markRead(id:number, recipientType:'owner'|'employee', recipientId:string): Promise<boolean> {
    const result = await sql.run(`UPDATE admin_notifications SET read_at=${sql.nowExpr} WHERE id=? AND recipient_type=? AND recipient_id=? AND read_at IS NULL`,[id,recipientType,recipientId]);
    return result.changes > 0;
  },
  async markAllRead(recipientType:'owner'|'employee', recipientId:string): Promise<number> {
    const result = await sql.run(`UPDATE admin_notifications SET read_at=${sql.nowExpr} WHERE recipient_type=? AND recipient_id=? AND read_at IS NULL`,[recipientType,recipientId]);
    return result.changes;
  },
  async preferences(employeeId:number): Promise<{whatsappEnabled:boolean}> {
    const row = await sql.get<{whatsapp_enabled:number}>('SELECT whatsapp_enabled FROM employee_notification_preferences WHERE employee_id=?',[employeeId]);
    return { whatsappEnabled: row?.whatsapp_enabled === 1 };
  },
  async setWhatsAppPreference(employeeId:number, enabled:boolean): Promise<void> {
    await sql.run(`INSERT INTO employee_notification_preferences (employee_id,whatsapp_enabled,whatsapp_consent_at,whatsapp_consent_source) VALUES (?,?,CASE WHEN ?=1 THEN ${sql.nowExpr} ELSE NULL END,'employee_settings') ON CONFLICT(employee_id) DO UPDATE SET whatsapp_enabled=excluded.whatsapp_enabled, whatsapp_consent_at=CASE WHEN excluded.whatsapp_enabled=1 THEN ${sql.nowExpr} ELSE NULL END, whatsapp_consent_source=CASE WHEN excluded.whatsapp_enabled=1 THEN 'employee_settings' ELSE NULL END, updated_at=${sql.nowExpr}`,[employeeId,enabled?1:0,enabled?1:0]);
  },
};
