import { sql } from './connection';

export type ChangeResultStatus = 'PENDING' | 'COMPLETED' | 'SKIPPED' | 'AMBIGUOUS' | 'FAILED_SAFE';

export interface WebhookChangeResult {
  id: number;
  webhookEventId: number;
  unitKey: string;
  unitKind: string;
  phoneNumberId: string | null;
  wamid: string | null;
  status: ChangeResultStatus;
  reasonCode: string | null;
  reservationWamid: string | null;
  outboundIntentId: number | null;
}

type Row = { id:number; webhook_event_id:number; unit_key:string; unit_kind:string; phone_number_id:string|null; wamid:string|null; status:string; reason_code:string|null; reservation_wamid:string|null; outbound_intent_id:number|null };
function shape(r: Row): WebhookChangeResult {
  return { id:Number(r.id), webhookEventId:Number(r.webhook_event_id), unitKey:r.unit_key, unitKind:r.unit_kind, phoneNumberId:r.phone_number_id, wamid:r.wamid, status:r.status as ChangeResultStatus, reasonCode:r.reason_code, reservationWamid:r.reservation_wamid, outboundIntentId:r.outbound_intent_id == null ? null : Number(r.outbound_intent_id) };
}

export const whatsappWebhookChangeResults = {
  async upsert(input: { webhookEventId: number; unitKey: string; unitKind: string; phoneNumberId?: string | null; wamid?: string | null; status: ChangeResultStatus; reasonCode?: string | null; reservationWamid?: string | null; outboundIntentId?: number | null }): Promise<WebhookChangeResult> {
    await sql.run(
      `INSERT INTO whatsapp_webhook_change_results (webhook_event_id,unit_key,unit_kind,phone_number_id,wamid,status,reason_code,reservation_wamid,outbound_intent_id)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(webhook_event_id,unit_key) DO UPDATE SET
         status=excluded.status,
         reason_code=excluded.reason_code,
         reservation_wamid=COALESCE(excluded.reservation_wamid, whatsapp_webhook_change_results.reservation_wamid),
         outbound_intent_id=COALESCE(excluded.outbound_intent_id, whatsapp_webhook_change_results.outbound_intent_id),
         phone_number_id=COALESCE(excluded.phone_number_id, whatsapp_webhook_change_results.phone_number_id),
         wamid=COALESCE(excluded.wamid, whatsapp_webhook_change_results.wamid),
         updated_at=${sql.nowExpr}`,
      [input.webhookEventId, input.unitKey, input.unitKind, input.phoneNumberId ?? null, input.wamid ?? null, input.status, input.reasonCode ?? null, input.reservationWamid ?? null, input.outboundIntentId ?? null],
    );
    const row = await sql.get<Row>('SELECT * FROM whatsapp_webhook_change_results WHERE webhook_event_id=? AND unit_key=?', [input.webhookEventId, input.unitKey]);
    if (!row) throw new Error('WHATSAPP_CHANGE_RESULT_NOT_SAVED');
    return shape(row);
  },
  async get(webhookEventId: number, unitKey: string): Promise<WebhookChangeResult | null> {
    const row = await sql.get<Row>('SELECT * FROM whatsapp_webhook_change_results WHERE webhook_event_id=? AND unit_key=?', [webhookEventId, unitKey]);
    return row ? shape(row) : null;
  },
  async listForEvent(webhookEventId: number): Promise<WebhookChangeResult[]> {
    const rows = await sql.all<Row>('SELECT * FROM whatsapp_webhook_change_results WHERE webhook_event_id=? ORDER BY id ASC', [webhookEventId]);
    return rows.map(shape);
  },
  async hasUnresolved(webhookEventId: number): Promise<boolean> {
    const row = await sql.get<{ c: number }>(`SELECT COUNT(*) as c FROM whatsapp_webhook_change_results WHERE webhook_event_id=? AND status NOT IN ('COMPLETED','SKIPPED')`, [webhookEventId]);
    return Number(row?.c || 0) > 0;
  },
};