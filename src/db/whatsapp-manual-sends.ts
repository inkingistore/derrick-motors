import { sql } from './connection';

export interface WhatsAppManualSend {
  id: number;
  idempotencyKey: string;
  conversationId: number;
  employeeId: number | null;
  phoneNumberId: string;
  recipientPhone: string;
  messageType: string;
  payload: string;
  status: 'PROCESSING' | 'SENT' | 'AMBIGUOUS' | 'FAILED';
  wamid: string | null;
  errorMessage: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
}

type Row = {
  id: number; idempotency_key: string; conversation_id: number; employee_id: number | null;
  phone_number_id: string; recipient_phone: string; message_type: string; payload: string;
  status: string; wamid: string | null; error_message: string | null; reviewed_at: string | null; review_note: string | null; created_at: string;
};
function shape(r: Row): WhatsAppManualSend {
  return { id: Number(r.id), idempotencyKey: r.idempotency_key, conversationId: Number(r.conversation_id), employeeId: r.employee_id === null ? null : Number(r.employee_id), phoneNumberId: r.phone_number_id, recipientPhone: r.recipient_phone, messageType: r.message_type, payload: r.payload, status: r.status as WhatsAppManualSend['status'], wamid: r.wamid, errorMessage: r.error_message, reviewedAt: r.reviewed_at, reviewNote: r.review_note, createdAt: r.created_at };
}

export const whatsappManualSends = {
  async createOrGet(input: { idempotencyKey: string; conversationId: number; employeeId: number | null; phoneNumberId: string; recipientPhone: string; messageType: string; payload: unknown }) {
    const result = await sql.run(`INSERT INTO whatsapp_manual_sends (idempotency_key,conversation_id,employee_id,phone_number_id,recipient_phone,message_type,payload,status) VALUES (?,?,?,?,?,?,?,'PROCESSING') ON CONFLICT(idempotency_key) DO NOTHING`, [input.idempotencyKey,input.conversationId,input.employeeId,input.phoneNumberId,input.recipientPhone,input.messageType,JSON.stringify(input.payload)]);
    const row = await sql.get<Row>('SELECT * FROM whatsapp_manual_sends WHERE idempotency_key=?', [input.idempotencyKey]);
    if (!row) throw new Error('WHATSAPP_MANUAL_SEND_NOT_SAVED');
    return { event: shape(row), inserted: result.changes > 0 };
  },
  async retryDefiniteFailure(id: number, idempotencyKey: string): Promise<boolean> {
    const result = await sql.run(`UPDATE whatsapp_manual_sends SET status='PROCESSING',error_message=NULL,updated_at=${sql.nowExpr} WHERE id=? AND idempotency_key=? AND status='FAILED'`, [id,idempotencyKey]);
    return result.changes > 0;
  },
  async markSent(id: number, idempotencyKey: string, wamid: string): Promise<boolean> {
    const result = await sql.run(`UPDATE whatsapp_manual_sends SET status='SENT',wamid=?,error_message=NULL,updated_at=${sql.nowExpr} WHERE id=? AND idempotency_key=? AND status='PROCESSING'`, [wamid,id,idempotencyKey]);
    return result.changes > 0;
  },
  async markAmbiguous(id: number, idempotencyKey: string, error: string, wamid?: string | null): Promise<void> {
    await sql.run(`UPDATE whatsapp_manual_sends SET status='AMBIGUOUS',wamid=COALESCE(?,wamid),error_message=?,updated_at=${sql.nowExpr} WHERE id=? AND idempotency_key=? AND status='PROCESSING'`, [wamid || null,String(error).slice(0,2000),id,idempotencyKey]);
  },
  async markFailed(id: number, idempotencyKey: string, error: string): Promise<void> {
    await sql.run(`UPDATE whatsapp_manual_sends SET status='FAILED',error_message=?,updated_at=${sql.nowExpr} WHERE id=? AND idempotency_key=? AND status='PROCESSING'`, [String(error).slice(0,2000),id,idempotencyKey]);
  },
  async recoverStale(olderThanMs = 120000): Promise<number> {
    const cutoff = new Date(Date.now() - Math.max(60000, olderThanMs)).toISOString().replace('T', ' ').slice(0, 19);
    const result = await sql.run(`UPDATE whatsapp_manual_sends SET status='AMBIGUOUS',error_message=COALESCE(error_message,'Manual send worker stopped before recording the outcome'),updated_at=${sql.nowExpr} WHERE status='PROCESSING' AND updated_at < ?`, [cutoff]);
    return result.changes;
  },
  async reconcileByWamid(wamid: string, deliveryStatus: string, error?: string | null): Promise<WhatsAppManualSend | null> {
    const row = await sql.get<Row>("SELECT * FROM whatsapp_manual_sends WHERE wamid=? AND status IN ('SENT','AMBIGUOUS','FAILED') ORDER BY id DESC LIMIT 1", [wamid]);
    if (!row) return null;
    const status = deliveryStatus === 'failed' ? 'FAILED' : 'SENT';
    await sql.run(`UPDATE whatsapp_manual_sends SET status=?,error_message=?,updated_at=${sql.nowExpr} WHERE id=?`, [status, status === 'FAILED' ? String(error || 'Meta reported delivery failure').slice(0,2000) : null, row.id]);
    return shape({ ...row, status, error_message: status === 'FAILED' ? String(error || 'Meta reported delivery failure') : null });
  },
  async listAmbiguous(limit = 50) {
    const rows = await sql.all<Row>(`SELECT * FROM whatsapp_manual_sends WHERE status='AMBIGUOUS' AND reviewed_at IS NULL ORDER BY created_at DESC LIMIT ?`, [Math.max(1, Math.min(100, limit))]);
    return rows.map(shape);
  },
  async markReviewed(id: number, note: string): Promise<boolean> {
    const result = await sql.run(`UPDATE whatsapp_manual_sends SET reviewed_at=?,review_note=?,updated_at=${sql.nowExpr} WHERE id=? AND status='AMBIGUOUS' AND reviewed_at IS NULL`, [new Date().toISOString(),String(note).slice(0,1000),id]);
    return result.changes > 0;
  },
};
