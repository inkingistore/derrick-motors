import { sql } from './connection';
import { whatsappConversations } from './whatsapp-conversations';

export interface WhatsAppMessage {
  id: number; wamid: string | null; phone: string; direction: 'inbound' | 'outbound';
  messageType: string; body: string; deliveryStatus: string; customerId: number | null; createdAt: string;
}
type Row = { id:number; wamid:string|null; phone:string; direction:string; message_type:string; body:string; delivery_status:string; customer_id:number|null; phone_number_id:string|null; employee_id:number|null; created_at:string };
function shape(r:Row):WhatsAppMessage { return {id:Number(r.id),wamid:r.wamid,phone:r.phone,direction:r.direction as WhatsAppMessage['direction'],messageType:r.message_type,body:r.body,deliveryStatus:r.delivery_status,customerId:r.customer_id===null?null:Number(r.customer_id),createdAt:r.created_at}; }
export const whatsappInbox = {
  async hasWamid(wamid:string) { return Boolean(await sql.get<{id:number}>('SELECT id FROM whatsapp_messages WHERE wamid=?',[wamid])); },
  async record(input:{wamid?:string|null;phone:string;direction:'inbound'|'outbound';body:string;status?:string;phoneNumberId?:string|null;employeeId?:number|null}) {
    const customer = await sql.get<{id:number}>('SELECT id FROM customers WHERE phone=? OR whatsapp=? ORDER BY id DESC LIMIT 1',[input.phone,input.phone]);
    if (input.wamid) {
      const existing=await sql.get<Row>('SELECT * FROM whatsapp_messages WHERE wamid=?',[input.wamid]);
      if(existing) return shape(existing);
    }
    const conversation = await whatsappConversations.getOrCreate({ customerPhone: input.phone, customerId: customer?.id ?? null, employeeId: input.employeeId ?? null, phoneNumberId: input.phoneNumberId ?? null });
    const id=await sql.insert('INSERT INTO whatsapp_messages (wamid,phone,direction,body,delivery_status,customer_id,phone_number_id,employee_id,conversation_id) VALUES (?,?,?,?,?,?,?,?,?)',[input.wamid??null,input.phone,input.direction,input.body,input.status??(input.direction==='inbound'?'received':'sent'),customer?.id??null,input.phoneNumberId??null,input.employeeId??null,conversation.id]);
    await whatsappConversations.touch(conversation.id);
    const row=await sql.get<Row>('SELECT * FROM whatsapp_messages WHERE id=?',[id]);
    if(!row) throw new Error('WHATSAPP_MESSAGE_NOT_SAVED');
    return shape(row);
  },
  async list(filters:{phone?:string;limit?:number}={}) {
    const limit=Math.min(Math.max(filters.limit??100,1),300);
    const rows=filters.phone
      ? await sql.all<Row>('SELECT * FROM whatsapp_messages WHERE phone=? ORDER BY id DESC LIMIT ?',[filters.phone,limit])
      : await sql.all<Row>('SELECT * FROM whatsapp_messages ORDER BY id DESC LIMIT ?',[limit]);
    return rows.map(shape);
  }
};
