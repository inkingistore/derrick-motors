import { sql } from './connection';

export type WhatsAppWebhookEventStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'AMBIGUOUS';

export interface WhatsAppWebhookEvent {
  id: number;
  eventKey: string;
  payload: string;
  status: WhatsAppWebhookEventStatus;
  attempts: number;
  claimedBy: string | null;
  leaseExpiresAt: string | null;
  errorMessage: string | null;
  receivedAt: string;
  processedAt: string | null;
}

type Row = {
  id: number; event_key: string; payload: string; status: string; attempts: number;
  claimed_by: string | null; lease_expires_at: string | null; error_message: string | null;
  received_at: string; processed_at: string | null;
};

function shape(row: Row): WhatsAppWebhookEvent {
  return {
    id: Number(row.id), eventKey: row.event_key, payload: row.payload,
    status: row.status as WhatsAppWebhookEventStatus, attempts: Number(row.attempts || 0),
    claimedBy: row.claimed_by, leaseExpiresAt: row.lease_expires_at,
    errorMessage: row.error_message, receivedAt: row.received_at, processedAt: row.processed_at,
  };
}

export const whatsappWebhookEvents = {
  /** Idempotently stores a signed Meta payload before acknowledging its delivery. */
  async enqueue(eventKey: string, payload: unknown): Promise<{ event: WhatsAppWebhookEvent; inserted: boolean }> {
    const serialized = JSON.stringify(payload);
    const result = await sql.run(
      `INSERT INTO whatsapp_webhook_events (event_key, payload, status) VALUES (?,?, 'QUEUED') ON CONFLICT(event_key) DO NOTHING`,
      [eventKey, serialized],
    );
    const row = await sql.get<Row>('SELECT * FROM whatsapp_webhook_events WHERE event_key=?', [eventKey]);
    if (!row) throw new Error('WHATSAPP_WEBHOOK_EVENT_NOT_SAVED');
    return { event: shape(row), inserted: result.changes > 0 };
  },

  async get(id: number): Promise<WhatsAppWebhookEvent | null> {
    const row = await sql.get<Row>('SELECT * FROM whatsapp_webhook_events WHERE id=?', [id]);
    return row ? shape(row) : null;
  },

  async queued(limit = 10): Promise<WhatsAppWebhookEvent[]> {
    const rows = await sql.all<Row>(`SELECT * FROM whatsapp_webhook_events WHERE status='QUEUED' ORDER BY id ASC LIMIT ?`, [Math.max(1, Math.min(50, Math.floor(limit)))]);
    return rows.map(shape);
  },

  async claim(id: number, workerId: string, leaseMs = 60000): Promise<boolean> {
    const expires = new Date(Date.now() + leaseMs).toISOString();
    const result = await sql.run(
      `UPDATE whatsapp_webhook_events SET status='PROCESSING', claimed_by=?, claimed_at=?, lease_expires_at=?, attempts=attempts+1
       WHERE id=? AND status='QUEUED'`,
      [workerId, new Date().toISOString(), expires, id],
    );
    return result.changes > 0;
  },

  /** A killed worker may have sent an AI reply; never automatically replay it. */
  async recoverStale(): Promise<number> {
    const result = await sql.run(
      `UPDATE whatsapp_webhook_events SET status='AMBIGUOUS', error_message=COALESCE(error_message,'Worker lease expired; processing outcome requires review'), claimed_by=NULL, claimed_at=NULL, lease_expires_at=NULL
       WHERE status='PROCESSING' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?`,
      [new Date().toISOString()],
    );
    return result.changes;
  },

  async complete(id: number, workerId: string): Promise<boolean> {
    const result = await sql.run(
      `UPDATE whatsapp_webhook_events SET status='COMPLETED', payload='{}', processed_at=?, claimed_by=NULL, claimed_at=NULL, lease_expires_at=NULL, error_message=NULL
       WHERE id=? AND status='PROCESSING' AND claimed_by=?`,
      [new Date().toISOString(), id, workerId],
    );
    return result.changes > 0;
  },

  async ambiguous(id: number, workerId: string, error: string): Promise<void> {
    await sql.run(
      `UPDATE whatsapp_webhook_events SET status='AMBIGUOUS', error_message=?, claimed_by=NULL, claimed_at=NULL, lease_expires_at=NULL
       WHERE id=? AND status='PROCESSING' AND claimed_by=?`,
      [String(error).slice(0, 2000), id, workerId],
    );
  },

  async listAmbiguous(limit = 50): Promise<WhatsAppWebhookEvent[]> {
    const rows = await sql.all<Row>(`SELECT * FROM whatsapp_webhook_events WHERE status='AMBIGUOUS' ORDER BY received_at DESC LIMIT ?`, [Math.max(1, Math.min(100, Math.floor(limit)))]);
    return rows.map(shape);
  },

  async markReviewed(id: number, note: string): Promise<boolean> {
    const result = await sql.run(
      `UPDATE whatsapp_webhook_events SET status='COMPLETED', payload='{}', error_message=?, processed_at=? WHERE id=? AND status='AMBIGUOUS'`,
      [`Reviewed by owner: ${String(note || 'No reply replayed').slice(0, 1000)}`, new Date().toISOString(), id],
    );
    return result.changes > 0;
  },
};
