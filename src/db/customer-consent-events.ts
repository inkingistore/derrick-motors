import { sql } from './connection';

export interface CustomerConsentEvent {
  id: number;
  customerId: number;
  channel: string;
  action: 'opt_in' | 'opt_out' | 'reconsent';
  source: string | null;
  actor: string | null;
  note: string | null;
  createdAt: string;
}

type Row = {
  id: number; customer_id: number; channel: string; action: string;
  source: string | null; actor: string | null; note: string | null; created_at: string;
};

function shape(r: Row): CustomerConsentEvent {
  return {
    id: Number(r.id),
    customerId: Number(r.customer_id),
    channel: r.channel,
    action: r.action as CustomerConsentEvent['action'],
    source: r.source,
    actor: r.actor,
    note: r.note,
    createdAt: r.created_at,
  };
}

export const customerConsentEvents = {
  async log(input: { customerId: number; action: CustomerConsentEvent['action']; channel?: string; source?: string | null; actor?: string | null; note?: string | null }) {
    const id = await sql.insert(
      'INSERT INTO customer_consent_events (customer_id, channel, action, source, actor, note) VALUES (?,?,?,?,?,?)',
      [input.customerId, input.channel || 'whatsapp', input.action, input.source ?? null, input.actor ?? null, input.note ?? null]
    );
    const row = await sql.get<Row>('SELECT * FROM customer_consent_events WHERE id=?', [id]);
    if (!row) throw new Error('CONSENT_EVENT_NOT_CREATED');
    return shape(row);
  },
  async listForCustomer(customerId: number) {
    const rows = await sql.all<Row>('SELECT * FROM customer_consent_events WHERE customer_id=? ORDER BY created_at DESC, id DESC', [customerId]);
    return rows.map(shape);
  },
};
