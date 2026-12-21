import { sql } from './connection';

export type OutboundIntentStatus = 'PENDING' | 'SENDING' | 'SENT' | 'FAILED' | 'AMBIGUOUS';
export type OutboundOwnerReviewStatus = 'none' | 'needs_review' | 'confirmed_sent' | 'confirmed_failed' | 'retry_approved';

export interface OutboundIntent {
  id: number;
  idempotencyKey: string;
  sourceKind: string;
  sourceRef: string;
  conversationId: number | null;
  phoneNumberId: string;
  employeeId: number | null;
  toPhone: string;
  messageKind: string;
  payloadHash: string;
  payloadJson: string;
  status: OutboundIntentStatus;
  providerMessageId: string | null;
  providerResponseJson: string | null;
  attemptCount: number;
  lastErrorCode: string | null;
  ownerReviewStatus: OutboundOwnerReviewStatus;
  ownerReviewedBy: string | null;
  ownerReviewNote: string | null;
  ownerReviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
}

type Row = {
  id:number; idempotency_key:string; source_kind:string; source_ref:string; conversation_id:number|null; phone_number_id:string; employee_id:number|null;
  to_phone:string; message_kind:string; payload_hash:string; payload_json:string; status:string; provider_message_id:string|null; provider_response_json:string|null;
  attempt_count:number; last_error_code:string|null; owner_review_status:string; owner_reviewed_by:string|null; owner_review_note:string|null; owner_reviewed_at:string|null; created_at:string; updated_at:string; sent_at:string|null;
};
function shape(r: Row): OutboundIntent {
  return {
    id:Number(r.id), idempotencyKey:r.idempotency_key, sourceKind:r.source_kind, sourceRef:r.source_ref,
    conversationId:r.conversation_id==null?null:Number(r.conversation_id), phoneNumberId:r.phone_number_id, employeeId:r.employee_id==null?null:Number(r.employee_id),
    toPhone:r.to_phone, messageKind:r.message_kind, payloadHash:r.payload_hash, payloadJson:r.payload_json, status:r.status as OutboundIntentStatus,
    providerMessageId:r.provider_message_id, providerResponseJson:r.provider_response_json, attemptCount:Number(r.attempt_count||0), lastErrorCode:r.last_error_code,
    ownerReviewStatus:(r.owner_review_status||'none') as OutboundOwnerReviewStatus, ownerReviewedBy:r.owner_reviewed_by, ownerReviewNote:r.owner_review_note, ownerReviewedAt:r.owner_reviewed_at,
    createdAt:r.created_at, updatedAt:r.updated_at, sentAt:r.sent_at,
  };
}

export function safeErrorCode(err: unknown, fallback: string): string {
  const msg = String((err as any)?.message || err || fallback || '');
  // Never include obvious token-like strings.
  return msg.replace(/EA[A-Za-z0-9]{10,}/g, '[redacted]').slice(0, 200) || fallback;
}

export const whatsappOutboundIntents = {
  async getById(id: number): Promise<OutboundIntent | null> {
    const row = await sql.get<Row>('SELECT * FROM whatsapp_outbound_intents WHERE id=?', [id]);
    return row ? shape(row) : null;
  },
  async getByIdempotencyKey(key: string): Promise<OutboundIntent | null> {
    const row = await sql.get<Row>('SELECT * FROM whatsapp_outbound_intents WHERE idempotency_key=?', [key]);
    return row ? shape(row) : null;
  },
  async createOrGet(input: { idempotencyKey:string; sourceKind:string; sourceRef:string; conversationId?:number|null; phoneNumberId:string; employeeId?:number|null; toPhone:string; messageKind:string; payloadHash:string; payloadJson:string }): Promise<{ intent: OutboundIntent; inserted: boolean }> {
    const result = await sql.run(
      `INSERT INTO whatsapp_outbound_intents (idempotency_key,source_kind,source_ref,conversation_id,phone_number_id,employee_id,to_phone,message_kind,payload_hash,payload_json,status)
       VALUES (?,?,?,?,?,?,?,?,?,?, 'PENDING') ON CONFLICT(idempotency_key) DO NOTHING`,
      [input.idempotencyKey,input.sourceKind,input.sourceRef,input.conversationId ?? null,input.phoneNumberId,input.employeeId ?? null,input.toPhone,input.messageKind,input.payloadHash,input.payloadJson],
    );
    const row = await sql.get<Row>('SELECT * FROM whatsapp_outbound_intents WHERE idempotency_key=?', [input.idempotencyKey]);
    if (!row) throw new Error('WHATSAPP_OUTBOUND_INTENT_NOT_SAVED');
    return { intent: shape(row), inserted: result.changes > 0 };
  },
  async claimSending(id: number, idempotencyKey: string): Promise<boolean> {
    const result = await sql.run(
      `UPDATE whatsapp_outbound_intents SET status='SENDING', attempt_count=attempt_count+1, last_error_code=NULL, updated_at=${sql.nowExpr}
       WHERE id=? AND idempotency_key=? AND status='PENDING'`,
      [id, idempotencyKey],
    );
    return result.changes > 0;
  },
  /** Only for confirmed pre-handoff failures that were explicitly owner-approved as a new intent path. */
  async claimSendingApprovedRetry(id: number, idempotencyKey: string): Promise<boolean> {
    const result = await sql.run(
      `UPDATE whatsapp_outbound_intents SET status='SENDING', attempt_count=attempt_count+1, last_error_code=NULL, owner_review_status='retry_approved', updated_at=${sql.nowExpr}
       WHERE id=? AND idempotency_key=? AND status='FAILED' AND owner_review_status='retry_approved'`,
      [id, idempotencyKey],
    );
    return result.changes > 0;
  },
  async markSent(id: number, idempotencyKey: string, providerMessageId: string | null, providerResponseJson?: string | null): Promise<boolean> {
    const result = await sql.run(
      `UPDATE whatsapp_outbound_intents SET status='SENT', provider_message_id=COALESCE(?,provider_message_id), provider_response_json=COALESCE(?,provider_response_json), sent_at=${sql.nowExpr}, updated_at=${sql.nowExpr}, last_error_code=NULL
       WHERE id=? AND idempotency_key=? AND status='SENDING'`,
      [providerMessageId, providerResponseJson ?? null, id, idempotencyKey],
    );
    return result.changes > 0;
  },
  async markFailed(id: number, idempotencyKey: string, errorCode: string): Promise<void> {
    await sql.run(
      `UPDATE whatsapp_outbound_intents SET status='FAILED', last_error_code=?, updated_at=${sql.nowExpr}
       WHERE id=? AND idempotency_key=? AND status='SENDING'`,
      [String(errorCode).slice(0,200), id, idempotencyKey],
    );
  },
  async markAmbiguous(id: number, idempotencyKey: string, errorCode: string, providerMessageId?: string | null): Promise<void> {
    await sql.run(
      `UPDATE whatsapp_outbound_intents SET status='AMBIGUOUS', last_error_code=?, provider_message_id=COALESCE(?,provider_message_id), owner_review_status='needs_review', updated_at=${sql.nowExpr}
       WHERE id=? AND idempotency_key=? AND status IN ('SENDING','PENDING')`,
      [String(errorCode).slice(0,200), providerMessageId ?? null, id, idempotencyKey],
    );
  },
  async recoverStale(olderThanMs = 120000): Promise<number> {
    const cutoff = new Date(Date.now() - Math.max(60000, olderThanMs)).toISOString();
    const result = await sql.run(
      `UPDATE whatsapp_outbound_intents SET status='AMBIGUOUS', last_error_code=COALESCE(last_error_code,'STALE_OUTBOUND_SEND_NEEDS_REVIEW'), owner_review_status='needs_review', updated_at=${sql.nowExpr}
       WHERE status='SENDING' AND updated_at < ?`,
      [cutoff],
    );
    return result.changes;
  },
  async listForReview(limit = 100): Promise<OutboundIntent[]> {
    const rows = await sql.all<Row>(`SELECT * FROM whatsapp_outbound_intents WHERE status IN ('AMBIGUOUS','FAILED') ORDER BY updated_at DESC LIMIT ?`, [Math.max(1, Math.min(200, limit))]);
    return rows.map(shape);
  },
  async markOwnerReview(id: number, input: { status: OutboundIntentStatus; ownerReviewStatus: OutboundOwnerReviewStatus; ownerReviewedBy: string; ownerReviewNote: string; providerMessageId?: string | null }): Promise<boolean> {
    const result = await sql.run(
      `UPDATE whatsapp_outbound_intents SET status=?, owner_review_status=?, owner_reviewed_by=?, owner_review_note=?, owner_reviewed_at=${sql.nowExpr}, provider_message_id=COALESCE(?,provider_message_id), updated_at=${sql.nowExpr}
       WHERE id=?`,
      [input.status, input.ownerReviewStatus, input.ownerReviewedBy, String(input.ownerReviewNote).slice(0,1000), input.providerMessageId ?? null, id],
    );
    return result.changes > 0;
  },
};