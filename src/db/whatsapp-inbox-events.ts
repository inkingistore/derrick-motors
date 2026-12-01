import { sql } from './connection';

export interface WhatsAppInboxEvent {
  id: number;
  eventType: string;
  reason: string | null;
  conversationId: number | null;
  payload: unknown;
  createdAt: string;
}

type Row = {
  id: number;
  event_type: string;
  reason: string | null;
  conversation_id: number | null;
  payload: string;
  created_at: string;
};

function shape(row: Row): WhatsAppInboxEvent {
  let payload: unknown = {};
  try { payload = JSON.parse(row.payload); } catch { /* keep a safe empty payload */ }
  return {
    id: Number(row.id),
    eventType: row.event_type,
    reason: row.reason,
    conversationId: row.conversation_id === null ? null : Number(row.conversation_id),
    payload,
    createdAt: row.created_at,
  };
}

/**
 * Durable change feed for the shared WhatsApp Inbox.
 *
 * A serverless request that accepts an inbound webhook and the request that
 * holds an SSE connection are usually different instances, so an in-process
 * EventEmitter cannot fan out between them. This table is the cross-instance
 * bus: writers append one row, readers tail it by monotonically increasing id.
 */
export const whatsappInboxEvents = {
  /** Appends one change and returns its sequence id. */
  async append(input: { type: string; reason?: string | null; conversationId?: number | null; payload?: Record<string, unknown> }): Promise<number> {
    return sql.insert(
      'INSERT INTO whatsapp_inbox_events (event_type, reason, conversation_id, payload) VALUES (?,?,?,?)',
      [input.type, input.reason ?? null, input.conversationId ?? null, JSON.stringify(input.payload ?? {})],
    );
  },

  /** Highest sequence id currently stored; the SSE stream starts here. */
  async latestId(): Promise<number> {
    const row = await sql.get<{ id: number | null }>('SELECT MAX(id) AS id FROM whatsapp_inbox_events');
    return row?.id === null || row?.id === undefined ? 0 : Number(row.id);
  },

  /** Events strictly after `afterId`, oldest first. */
  async after(afterId: number, limit = 50): Promise<WhatsAppInboxEvent[]> {
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const rows = await sql.all<Row>(
      'SELECT * FROM whatsapp_inbox_events WHERE id > ? ORDER BY id ASC LIMIT ?',
      [Math.max(Number(afterId) || 0, 0), safeLimit],
    );
    return rows.map(shape);
  },

  /** Removes old rows so the feed cannot grow without bound. */
  async prune(maxAgeDays = 7): Promise<number> {
    const days = Math.min(Math.max(Number(maxAgeDays) || 7, 1), 90);
    // Both engines store `created_at` as a UTC `YYYY-MM-DD HH:MM:SS` string, so
    // an explicit cutoff compares correctly without engine-specific date SQL.
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
      .toISOString().slice(0, 19).replace('T', ' ');
    const result = await sql.run('DELETE FROM whatsapp_inbox_events WHERE created_at < ?', [cutoff]);
    return result.changes;
  },
};
