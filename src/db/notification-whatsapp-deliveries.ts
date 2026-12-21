import { sql } from './connection';

export type NotificationWhatsAppStatus = 'PENDING' | 'PROCESSING' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'AMBIGUOUS';
export interface NotificationWhatsAppDelivery {
  id:number; notificationId:number; employeeId:number; recipientPhone:string; senderPhoneNumberId:string|null;
  templateName:string|null; templateLanguage:string|null; status:NotificationWhatsAppStatus; attemptCount:number;
  nextAttemptAtMs:number; providerMessageId:string|null; lastErrorCode:string|null;
}
type Row = { id:number; notification_id:number; employee_id:number; recipient_phone:string; sender_phone_number_id:string|null; template_name:string|null; template_language:string|null; status:string; attempt_count:number; next_attempt_at_ms:number; provider_message_id:string|null; last_error_code:string|null };
const shape=(r:Row):NotificationWhatsAppDelivery=>({id:Number(r.id),notificationId:Number(r.notification_id),employeeId:Number(r.employee_id),recipientPhone:r.recipient_phone,senderPhoneNumberId:r.sender_phone_number_id,templateName:r.template_name,templateLanguage:r.template_language,status:r.status as NotificationWhatsAppStatus,attemptCount:Number(r.attempt_count||0),nextAttemptAtMs:Number(r.next_attempt_at_ms||0),providerMessageId:r.provider_message_id,lastErrorCode:r.last_error_code});

export const notificationWhatsAppDeliveries = {
  async enqueue(input:{notificationId:number;employeeId:number;recipientPhone:string}):Promise<NotificationWhatsAppDelivery>{
    await sql.run(`INSERT INTO employee_notification_whatsapp_deliveries (notification_id,employee_id,recipient_phone) VALUES (?,?,?) ON CONFLICT(notification_id,employee_id) DO NOTHING`,[input.notificationId,input.employeeId,input.recipientPhone]);
    const row=await sql.get<Row>('SELECT * FROM employee_notification_whatsapp_deliveries WHERE notification_id=? AND employee_id=?',[input.notificationId,input.employeeId]);
    if(!row)throw new Error('NOTIFICATION_WHATSAPP_ENQUEUE_FAILED'); return shape(row);
  },
  async claim(id:number):Promise<NotificationWhatsAppDelivery|null>{
    const result=await sql.run(`UPDATE employee_notification_whatsapp_deliveries SET status='PROCESSING',attempt_count=attempt_count+1,updated_at=${sql.nowExpr} WHERE id=? AND status='PENDING' AND next_attempt_at_ms<=?`,[id,Date.now()]);
    if(result.changes!==1)return null; const row=await sql.get<Row>('SELECT * FROM employee_notification_whatsapp_deliveries WHERE id=?',[id]); return row?shape(row):null;
  },
  async due(limit=20):Promise<NotificationWhatsAppDelivery[]>{
    const rows=await sql.all<Row>(`SELECT * FROM employee_notification_whatsapp_deliveries WHERE status='PENDING' AND next_attempt_at_ms<=? ORDER BY id ASC LIMIT ?`,[Date.now(),Math.max(1,Math.min(100,limit))]); return rows.map(shape);
  },
  async sent(id:number,senderPhoneNumberId:string,templateName:string,templateLanguage:string,wamid:string):Promise<void>{
    await sql.run(`UPDATE employee_notification_whatsapp_deliveries SET status='SENT',sender_phone_number_id=?,template_name=?,template_language=?,provider_message_id=?,sent_at=${sql.nowExpr},updated_at=${sql.nowExpr},last_error_code=NULL WHERE id=? AND status='PROCESSING'`,[senderPhoneNumberId,templateName,templateLanguage,wamid,id]);
  },
  async retry(id:number,errorCode:string,delayMs:number):Promise<void>{
    await sql.run(`UPDATE employee_notification_whatsapp_deliveries SET status='PENDING',last_error_code=?,next_attempt_at_ms=?,updated_at=${sql.nowExpr} WHERE id=? AND status='PROCESSING'`,[String(errorCode).slice(0,100),Date.now()+Math.max(1000,delayMs),id]);
  },
  async failed(id:number,errorCode:string,status:'FAILED'|'AMBIGUOUS'='FAILED'):Promise<void>{
    await sql.run(`UPDATE employee_notification_whatsapp_deliveries SET status=?,last_error_code=?,updated_at=${sql.nowExpr} WHERE id=? AND status='PROCESSING'`,[status,String(errorCode).slice(0,100),id]);
  },
  async reconcileByWamid(wamid:string,status:'sent'|'delivered'|'read'|'failed'):Promise<void>{
    if(status==='sent')return;
    if(status==='delivered')await sql.run(`UPDATE employee_notification_whatsapp_deliveries SET status='DELIVERED',delivered_at=COALESCE(delivered_at,${sql.nowExpr}),updated_at=${sql.nowExpr} WHERE provider_message_id=? AND status IN ('SENT','DELIVERED')`,[wamid]);
    else if(status==='read')await sql.run(`UPDATE employee_notification_whatsapp_deliveries SET status='READ',delivered_at=COALESCE(delivered_at,${sql.nowExpr}),read_at=COALESCE(read_at,${sql.nowExpr}),updated_at=${sql.nowExpr} WHERE provider_message_id=? AND status IN ('SENT','DELIVERED','READ')`,[wamid]);
    else await sql.run(`UPDATE employee_notification_whatsapp_deliveries SET status='FAILED',last_error_code=COALESCE(last_error_code,'META_DELIVERY_FAILED'),updated_at=${sql.nowExpr} WHERE provider_message_id=? AND status IN ('SENT','DELIVERED')`,[wamid]);
  },
};
