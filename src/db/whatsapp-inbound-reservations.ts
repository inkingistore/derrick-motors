import { sql } from './connection';

export type InboundReservationStatus = 'RESERVED' | 'PROCESSING' | 'INBOUND_PERSISTED' | 'COMPLETED' | 'AMBIGUOUS' | 'REVIEW_REQUIRED';

/**
 * Inbound reservation lifecycle (Phase 1.3):
 * - RESERVED: wamid reserved atomically before any side effects.
 * - PROCESSING: worker claimed ownership; inbound persistence may be in progress.
 * - INBOUND_PERSISTED: inbound conversation/message/media side effects were persisted; downstream
 *   processing (intercept/AI/outbound) has not reached terminal state.
 * - COMPLETED: downstream processing reached a terminal state (reply sent / no-reply terminal /
 *   intercepted terminal). Inbound persistence and outbound outcomes remain distinguishable via
 *   outbound intent ledger + side_effects_json.
 * - AMBIGUOUS: conflicting/stale/failed/uncertain state; review required. Never auto-replayed.
 * - REVIEW_REQUIRED: explicit manual review state.
 *
 * Valid transitions:
 *   (new) -> RESERVED
 *   RESERVED -> PROCESSING (claim owner)
 *   PROCESSING -> INBOUND_PERSISTED (inbound persisted checkpoint)
 *   PROCESSING|INBOUND_PERSISTED -> COMPLETED (downstream terminal)
 *   RESERVED|PROCESSING|INBOUND_PERSISTED -> AMBIGUOUS (error/stale/uncertain/conflict)
 *   any -> REVIEW_REQUIRED (manual)
 */

export interface InboundReservation {
  id: number;
  wamid: string;
  webhookEventId: number;
  entryIndex: number;
  changeIndex: number;
  messageIndex: number;
  phoneNumberId: string;
  employeeId: number | null;
  customerPhone: string;
  status: InboundReservationStatus;
  ownerWorkerId: string | null;
  leaseExpiresAt: string | null;
  attemptCount: number;
  lastErrorCode: string | null;
  sideEffectsJson: string;
  createdAt: string;
  updatedAt: string;
}

type Row = {
  id: number; wamid: string; webhook_event_id: number; entry_index: number; change_index: number; message_index: number;
  phone_number_id: string; employee_id: number | null; customer_phone: string; status: string; owner_worker_id: string | null;
  lease_expires_at: string | null; attempt_count: number; last_error_code: string | null; side_effects_json: string;
  created_at: string; updated_at: string;
};
function shape(r: Row): InboundReservation {
  return {
    id: Number(r.id), wamid: r.wamid, webhookEventId: Number(r.webhook_event_id), entryIndex: Number(r.entry_index || 0),
    changeIndex: Number(r.change_index || 0), messageIndex: Number(r.message_index || 0), phoneNumberId: r.phone_number_id,
    employeeId: r.employee_id == null ? null : Number(r.employee_id), customerPhone: r.customer_phone,
    status: r.status as InboundReservationStatus, ownerWorkerId: r.owner_worker_id, leaseExpiresAt: r.lease_expires_at,
    attemptCount: Number(r.attempt_count || 0), lastErrorCode: r.last_error_code, sideEffectsJson: r.side_effects_json || '{}',
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export function parseSideEffects(json: string | null | undefined): Record<string, unknown> {
  try { return JSON.parse(json || '{}') as Record<string, unknown>; } catch { return {}; }
}

export const whatsappInboundReservations = {
  async reserve(input: { wamid: string; webhookEventId: number; entryIndex: number; changeIndex: number; messageIndex: number; phoneNumberId: string; employeeId: number | null; customerPhone: string; ownerWorkerId: string; leaseMs?: number }): Promise<{ reservation: InboundReservation; inserted: boolean }> {
    const lease = new Date(Date.now() + Math.max(30000, input.leaseMs ?? 60000)).toISOString();
    const result = await sql.run(
      `INSERT INTO whatsapp_inbound_reservations (wamid,webhook_event_id,entry_index,change_index,message_index,phone_number_id,employee_id,customer_phone,status,owner_worker_id,lease_expires_at,attempt_count)
       VALUES (?,?,?,?,?,?,?,?, 'RESERVED', ?, ?, 1)
       ON CONFLICT(wamid) DO NOTHING`,
      [input.wamid, input.webhookEventId, input.entryIndex, input.changeIndex, input.messageIndex, input.phoneNumberId, input.employeeId, input.customerPhone, input.ownerWorkerId, lease],
    );
    const row = await sql.get<Row>('SELECT * FROM whatsapp_inbound_reservations WHERE wamid=?', [input.wamid]);
    if (!row) throw new Error('WHATSAPP_INBOUND_RESERVATION_NOT_SAVED');
    return { reservation: shape(row), inserted: result.changes > 0 };
  },

  async getByWamid(wamid: string): Promise<InboundReservation | null> {
    const row = await sql.get<Row>('SELECT * FROM whatsapp_inbound_reservations WHERE wamid=?', [wamid]);
    return row ? shape(row) : null;
  },

  async claim(wamid: string, ownerWorkerId: string, leaseMs = 60000): Promise<boolean> {
    const lease = new Date(Date.now() + Math.max(30000, leaseMs)).toISOString();
    const result = await sql.run(
      `UPDATE whatsapp_inbound_reservations SET status='PROCESSING', owner_worker_id=?, lease_expires_at=?, attempt_count=attempt_count+1, updated_at=${sql.nowExpr}
       WHERE wamid=? AND owner_worker_id=? AND status='RESERVED'`,
      [ownerWorkerId, lease, wamid, ownerWorkerId],
    );
    return result.changes > 0;
  },

  async markCheckpoint(wamid: string, ownerWorkerId: string, patch: Record<string, unknown>): Promise<boolean> {
    const existing = await this.getByWamid(wamid);
    if (!existing || existing.ownerWorkerId !== ownerWorkerId) return false;
    const merged = { ...parseSideEffects(existing.sideEffectsJson), ...patch };
    const result = await sql.run(
      `UPDATE whatsapp_inbound_reservations SET side_effects_json=?, updated_at=${sql.nowExpr} WHERE wamid=? AND owner_worker_id=? AND status IN ('RESERVED','PROCESSING','INBOUND_PERSISTED')`,
      [JSON.stringify(merged), wamid, ownerWorkerId],
    );
    return result.changes > 0;
  },

  /** Marks inbound side effects (conversation/message/media) as durably persisted. Downstream is still pending. */
  async markInboundPersisted(wamid: string, ownerWorkerId: string, patch: Record<string, unknown> = {}): Promise<boolean> {
    const existing = await this.getByWamid(wamid);
    if (!existing || existing.ownerWorkerId !== ownerWorkerId) return false;
    const merged = { ...parseSideEffects(existing.sideEffectsJson), ...patch, inbound_persisted_at: new Date().toISOString() };
    const result = await sql.run(
      `UPDATE whatsapp_inbound_reservations SET status='INBOUND_PERSISTED', side_effects_json=?, updated_at=${sql.nowExpr}
       WHERE wamid=? AND owner_worker_id=? AND status='PROCESSING'`,
      [JSON.stringify(merged), wamid, ownerWorkerId],
    );
    return result.changes > 0;
  },

  async complete(wamid: string, ownerWorkerId: string, patch: Record<string, unknown> = {}): Promise<boolean> {
    const existing = await this.getByWamid(wamid);
    if (!existing || existing.ownerWorkerId !== ownerWorkerId) return false;
    const merged = { ...parseSideEffects(existing.sideEffectsJson), ...patch, downstream_terminal_at: new Date().toISOString() };
    const result = await sql.run(
      `UPDATE whatsapp_inbound_reservations SET status='COMPLETED', side_effects_json=?, owner_worker_id=NULL, lease_expires_at=NULL, last_error_code=NULL, updated_at=${sql.nowExpr}
       WHERE wamid=? AND owner_worker_id=? AND status IN ('PROCESSING','INBOUND_PERSISTED')`,
      [JSON.stringify(merged), wamid, ownerWorkerId],
    );
    return result.changes > 0;
  },

  async ambiguous(wamid: string, ownerWorkerId: string, code: string, patch: Record<string, unknown> = {}): Promise<void> {
    const existing = await this.getByWamid(wamid);
    const merged = { ...parseSideEffects(existing?.sideEffectsJson), ...patch, ambiguous_at: new Date().toISOString(), ambiguous_code: String(code).slice(0, 200) };
    await sql.run(
      `UPDATE whatsapp_inbound_reservations SET status='AMBIGUOUS', side_effects_json=?, last_error_code=?, owner_worker_id=NULL, lease_expires_at=NULL, updated_at=${sql.nowExpr}
       WHERE wamid=? AND (owner_worker_id=? OR owner_worker_id IS NULL) AND status IN ('RESERVED','PROCESSING','INBOUND_PERSISTED')`,
      [JSON.stringify(merged), String(code).slice(0, 200), wamid, ownerWorkerId],
    );
  },

  /** Stale reservations are never auto-replayed/taken over. They become reviewable. */
  async recoverStale(): Promise<number> {
    const result = await sql.run(
      `UPDATE whatsapp_inbound_reservations SET status='AMBIGUOUS', last_error_code=COALESCE(last_error_code,'STALE_RESERVATION_NEEDS_REVIEW'), owner_worker_id=NULL, lease_expires_at=NULL, updated_at=${sql.nowExpr}
       WHERE status IN ('RESERVED','PROCESSING','INBOUND_PERSISTED') AND lease_expires_at IS NOT NULL AND lease_expires_at < ?`,
      [new Date().toISOString()],
    );
    return result.changes;
  },

  async listAmbiguous(limit = 50): Promise<InboundReservation[]> {
    const rows = await sql.all<Row>(`SELECT * FROM whatsapp_inbound_reservations WHERE status='AMBIGUOUS' ORDER BY updated_at DESC LIMIT ?`, [Math.max(1, Math.min(200, limit))]);
    return rows.map(shape);
  },
};