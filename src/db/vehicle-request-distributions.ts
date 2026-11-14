import { sql } from './connection';

export interface VehicleRequestDistribution {
  id: number;
  requestId: number;
  brokerCustomerId: number;
  phoneNumberId: string;
  wamid: string | null;
  status: 'PENDING' | 'QUEUED' | 'PROCESSING' | 'AMBIGUOUS' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'SKIPPED';
  errorMessage: string | null;
  skipReason: string | null;
  retryCount: number;
  nextRetryAt: string | null;
  claimedBy: string | null;
  claimedAt: string | null;
  leaseExpiresAt: string | null;
  createdAt: string;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  failedAt: string | null;
}

type Row = {
  id: number; request_id: number; broker_customer_id: number; phone_number_id: string; wamid: string | null;
  status: string; error_message: string | null; skip_reason: string | null; retry_count: number; next_retry_at: string | null;
  claimed_by: string | null; claimed_at: string | null; lease_expires_at: string | null;
  created_at: string; sent_at: string | null; delivered_at: string | null; read_at: string | null; failed_at: string | null;
};

function shape(r: Row): VehicleRequestDistribution {
  return {
    id: Number(r.id),
    requestId: Number(r.request_id),
    brokerCustomerId: Number(r.broker_customer_id),
    phoneNumberId: r.phone_number_id,
    wamid: r.wamid,
    status: r.status as VehicleRequestDistribution['status'],
    errorMessage: r.error_message,
    skipReason: r.skip_reason,
    retryCount: Number(r.retry_count || 0),
    nextRetryAt: r.next_retry_at,
    claimedBy: r.claimed_by,
    claimedAt: r.claimed_at,
    leaseExpiresAt: r.lease_expires_at,
    createdAt: r.created_at,
    sentAt: r.sent_at,
    deliveredAt: r.delivered_at,
    readAt: r.read_at,
    failedAt: r.failed_at,
  };
}

export const vehicleRequestDistributions = {
  async queued() {
    const rows = await sql.all<Row>("SELECT * FROM vehicle_request_distributions WHERE status='QUEUED' ORDER BY id");
    return rows.map(shape);
  },
  async recoverStale() {
    // Leases are written as ISO-8601 strings, so compare against the same
    // format. The engines' `nowExpr` renders 'YYYY-MM-DD HH:MM:SS', which sorts
    // before 'YYYY-MM-DDTHH:MM:SS.sssZ' — an expired lease would never match.
    await sql.run("UPDATE vehicle_request_distributions SET status='QUEUED', claimed_by=NULL, claimed_at=NULL, lease_expires_at=NULL WHERE status='PROCESSING' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?", [new Date().toISOString()]);
  },

  async forRequest(requestId: number) {
    const rows = await sql.all<Row>('SELECT * FROM vehicle_request_distributions WHERE request_id=? ORDER BY id', [requestId]);
    return rows.map(shape);
  },
  async get(requestId: number, brokerCustomerId: number) {
    const row = await sql.get<Row>('SELECT * FROM vehicle_request_distributions WHERE request_id=? AND broker_customer_id=?', [requestId, brokerCustomerId]);
    return row ? shape(row) : null;
  },
  async upsertPending(requestId: number, brokerCustomerId: number, phoneNumberId: string) {
    const existing = await this.get(requestId, brokerCustomerId);
    if (existing) return existing;
    const id = await sql.insert('INSERT INTO vehicle_request_distributions (request_id, broker_customer_id, phone_number_id, status) VALUES (?,?,?,?)', [requestId, brokerCustomerId, phoneNumberId, 'PENDING']);
    const row = await sql.get<Row>('SELECT * FROM vehicle_request_distributions WHERE id=?', [id]);
    if (!row) throw new Error('DISTRIBUTION_NOT_CREATED');
    return shape(row);
  },
  async markSent(id: number, wamid: string | null, workerId: string): Promise<number> {
    const result = await sql.run(`UPDATE vehicle_request_distributions SET status='SENT', wamid=?, sent_at=${sql.nowExpr}, claimed_by=NULL, claimed_at=NULL, lease_expires_at=NULL WHERE id=? AND status='AMBIGUOUS' AND claimed_by=?`, [wamid, id, workerId]);
    return result.changes;
  },
  async markFailed(id: number, error: string) {
    await sql.run(`UPDATE vehicle_request_distributions SET status='FAILED', error_message=?, failed_at=${sql.nowExpr}, claimed_by=NULL, claimed_at=NULL, lease_expires_at=NULL WHERE id=? AND status NOT IN ('SENT','DELIVERED','READ')`, [error, id]);
  },
  async claim(id: number, workerId: string, leaseMs: number) {
    const leaseExpires = new Date(Date.now() + leaseMs).toISOString();
    const r = await sql.run(`UPDATE vehicle_request_distributions SET status='PROCESSING', claimed_by=?, claimed_at=${sql.nowExpr}, lease_expires_at=? WHERE id=? AND status='QUEUED' AND (claimed_by IS NULL OR lease_expires_at IS NULL OR lease_expires_at < ?)`, [workerId, leaseExpires, id, new Date().toISOString()]);
    return r.changes > 0;
  },
  async releaseClaim(id: number, workerId: string) {
    await sql.run(`UPDATE vehicle_request_distributions SET claimed_by=NULL, claimed_at=NULL, lease_expires_at=NULL WHERE id=? AND claimed_by=?`, [id, workerId]);
  },
  async markSkipped(id: number, reason: string) {
    await sql.run(`UPDATE vehicle_request_distributions SET status='SKIPPED', skip_reason=? WHERE id=? AND status NOT IN ('SENT','DELIVERED','READ')`, [reason, id]);
  },
  async markDelivered(wamid: string) {
    // A delivery receipt is proof the message went out, so it also settles a
    // row parked in AMBIGUOUS after a send with an unknown outcome.
    await sql.run(`UPDATE vehicle_request_distributions SET status='DELIVERED', delivered_at=${sql.nowExpr} WHERE wamid=? AND status IN ('SENT','QUEUED','PENDING','AMBIGUOUS')`, [wamid]);
  },
  async ambiguous() {
    const rows = await sql.all<Row>("SELECT * FROM vehicle_request_distributions WHERE status='AMBIGUOUS' ORDER BY id");
    return rows.map(shape);
  },
  /**
   * Explicit admin resolution of an AMBIGUOUS row. Never re-sends anything:
   * `sent` records that the message did go out (the row becomes SENT and is
   * exempt from every future send), `failed` records that it did not (the row
   * becomes FAILED and can only be retried through the explicit retry-failed
   * action). The update is conditional on the row still being AMBIGUOUS, so a
   * Meta status that arrives first can never be overwritten blindly.
   */
  async resolveAmbiguous(id: number, outcome: 'sent' | 'failed', opts: { wamid?: string | null; note?: string | null } = {}) {
    const changed = outcome === 'sent'
      ? await sql.run(`UPDATE vehicle_request_distributions SET status='SENT', wamid=COALESCE(?, wamid), sent_at=${sql.nowExpr}, claimed_by=NULL, claimed_at=NULL, lease_expires_at=NULL WHERE id=? AND status='AMBIGUOUS' AND (claimed_by IS NULL OR (lease_expires_at IS NOT NULL AND lease_expires_at < ?))`, [opts.wamid ?? null, id, new Date().toISOString()])
      : await sql.run(`UPDATE vehicle_request_distributions SET status='FAILED', error_message=?, failed_at=${sql.nowExpr}, claimed_by=NULL, claimed_at=NULL, lease_expires_at=NULL WHERE id=? AND status='AMBIGUOUS' AND (claimed_by IS NULL OR (lease_expires_at IS NOT NULL AND lease_expires_at < ?))`, [(opts.note || '').trim() || 'Marked undelivered by admin review', id, new Date().toISOString()]);
    if (!changed || changed.changes <= 0) return null;
    const row = await sql.get<Row>('SELECT * FROM vehicle_request_distributions WHERE id=?', [id]);
    return row ? shape(row) : null;
  },
  async markRead(wamid: string) {
    await sql.run(`UPDATE vehicle_request_distributions SET status='READ', read_at=${sql.nowExpr} WHERE wamid=?`, [wamid]);
  },
};
