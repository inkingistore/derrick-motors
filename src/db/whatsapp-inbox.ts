import { sql } from './connection';
import type { SqlParam } from './base';
import { whatsappConversations } from './whatsapp-conversations';
import { customers } from './customers';
import { whatsappPhoneVariants, compactPhoneSql } from '../lib/whatsapp-phone';

export interface WhatsAppMessage {
  id: number; wamid: string | null; phone: string; direction: 'inbound' | 'outbound';
  messageType: string; body: string; deliveryStatus: string; customerId: number | null; phoneNumberId: string | null; createdAt: string;
}
type Row = { id:number; wamid:string|null; phone:string; direction:string; message_type:string; body:string; delivery_status:string; customer_id:number|null; phone_number_id:string|null; employee_id:number|null; created_at:string };
function shape(r:Row):WhatsAppMessage { return {id:Number(r.id),wamid:r.wamid,phone:r.phone,direction:r.direction as WhatsAppMessage['direction'],messageType:r.message_type,body:r.body,deliveryStatus:r.delivery_status,customerId:r.customer_id===null?null:Number(r.customer_id),phoneNumberId:r.phone_number_id,createdAt:r.created_at}; }
export const whatsappInbox = {
  async hasWamid(wamid:string) { return Boolean(await sql.get<{id:number}>('SELECT id FROM whatsapp_messages WHERE wamid=?',[wamid])); },
  async recordIfNew(input:{wamid?:string|null;phone:string;direction:'inbound'|'outbound';body:string;status?:string;messageType?:string;phoneNumberId?:string|null;employeeId?:number|null}) {
    const customer = await customers.findByWhatsAppPhone(input.phone);
    if (input.wamid) {
      const existing = await sql.get<Row>('SELECT * FROM whatsapp_messages WHERE wamid=?', [input.wamid]);
      if (existing) return { message: shape(existing), inserted: false };
    }
    const conversation = await whatsappConversations.getOrCreate({ customerPhone: input.phone, customerId: customer?.id ?? null, employeeId: input.employeeId ?? null, phoneNumberId: input.phoneNumberId ?? null });
    const values = [input.wamid ?? null,input.phone,input.direction,input.messageType ?? 'text',input.body,input.status ?? (input.direction === 'inbound' ? 'received' : 'sent'),customer?.id ?? null,input.phoneNumberId ?? null,input.employeeId ?? null,conversation.id];
    let insertedId = 0;
    if (input.wamid) {
      const result = await sql.run('INSERT INTO whatsapp_messages (wamid,phone,direction,message_type,body,delivery_status,customer_id,phone_number_id,employee_id,conversation_id) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(wamid) DO NOTHING', values);
      if (result.changes <= 0) {
        const existing = await sql.get<Row>('SELECT * FROM whatsapp_messages WHERE wamid=?', [input.wamid]);
        if (existing) return { message: shape(existing), inserted: false };
      }
    } else {
      insertedId = await sql.insert('INSERT INTO whatsapp_messages (wamid,phone,direction,message_type,body,delivery_status,customer_id,phone_number_id,employee_id,conversation_id) VALUES (?,?,?,?,?,?,?,?,?,?)', values);
    }
    const row = input.wamid
      ? await sql.get<Row>('SELECT * FROM whatsapp_messages WHERE wamid=?', [input.wamid])
      : await sql.get<Row>('SELECT * FROM whatsapp_messages WHERE id=?', [insertedId]);
    if (!row) throw new Error('WHATSAPP_MESSAGE_NOT_SAVED');
    await whatsappConversations.touch(conversation.id);
    return { message: shape(row), inserted: true };
  },
  async record(input:{wamid?:string|null;phone:string;direction:'inbound'|'outbound';body:string;status?:string;messageType?:string;phoneNumberId?:string|null;employeeId?:number|null}) {
    const result = await this.recordIfNew(input);
    return result.message;
  },
  async list(filters:{phone?:string;phoneNumberId?:string|null;limit?:number}={}) {
    const limit=Math.min(Math.max(filters.limit??100,1),300);
    const variants = filters.phone ? whatsappPhoneVariants(filters.phone) : [];
    const compactPhone = compactPhoneSql();
    const where: string[] = [];
    const params: SqlParam[] = [];
    if (variants.length) { where.push(`${compactPhone} IN (${variants.map(() => '?').join(',')})`); params.push(...variants); }
    if (Object.prototype.hasOwnProperty.call(filters, 'phoneNumberId')) {
      if (filters.phoneNumberId === null) where.push('phone_number_id IS NULL');
      else { where.push('phone_number_id=?'); params.push(filters.phoneNumberId); }
    }
    const rows = await sql.all<Row>(`SELECT * FROM whatsapp_messages${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`, [...params, limit]);
    return rows.map(shape);
  }
};
