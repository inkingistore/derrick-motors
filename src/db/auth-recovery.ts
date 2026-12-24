import crypto from 'crypto';
import { config } from '../config';
import { sql } from './connection';
import { employees } from './employees';
import { authSessions } from './auth-sessions';

const NOW = sql.nowExpr;

/** How long an employee's unverified request stays actionable for the owner. */
export const REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
/** How long an owner-issued, single-use recovery code stays valid. */
export const CODE_TTL_MS = 15 * 60 * 1000;
export const MAX_REDEEM_ATTEMPTS = 5;

interface RecoveryRow {
  id: number;
  employee_id: number;
  email: string;
  code_hash: string | null;
  status: string;
  attempts: number | bigint;
  requested_at: string;
  issued_at: string | null;
  expires_at: string | null;
  used_at: string | null;
  revoked_at: string | null;
  issued_by: string | null;
  full_name?: string | null;
}

export interface RecoveryRequest {
  id: number;
  employeeId: number;
  employeeName: string | null;
  email: string;
  status: string;
  attempts: number;
  requestedAt: string;
  issuedAt: string | null;
  expiresAt: string | null;
  usedAt: string | null;
  revokedAt: string | null;
  issuedBy: string | null;
}

export interface IssuedRecoveryCode {
  id: number;
  employeeId: number;
  email: string;
  code: string;
  expiresAt: string;
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function safeEqualHash(a: string, b: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function isExpired(expiresAt: string | null | undefined, now = Date.now()): boolean {
  if (!expiresAt) return true;
  const parsed = Date.parse(expiresAt);
  return !Number.isFinite(parsed) || parsed <= now;
}

function isoAfter(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

function toRequest(row: RecoveryRow): RecoveryRequest {
  return {
    id: Number(row.id),
    employeeId: Number(row.employee_id),
    employeeName: row.full_name ?? null,
    email: row.email,
    status: row.status,
    attempts: Number(row.attempts || 0),
    requestedAt: String(row.requested_at || ''),
    issuedAt: row.issued_at ?? null,
    expiresAt: row.expires_at ?? null,
    usedAt: row.used_at ?? null,
    revokedAt: row.revoked_at ?? null,
    issuedBy: row.issued_by ?? null,
  };
}

export const authRecovery = {
  /**
   * Record an unverified recovery request for an existing active employee.
   * Never reveals whether the email matched (handled by the route's generic response).
   */
  async request(email: string): Promise<void> {
    const normalized = String(email || '').trim().toLowerCase();
    // The Managing Director owns the ADMIN_PASSWORD credential and recovers it
    // out of band; the employee code flow must never target the owner's email.
    if (!normalized || normalized.length > 200) return;
    if (config.ownerEmail && normalized === config.ownerEmail) return;

    const employee = await sql.get<{ id: number; email: string }>(
      `SELECT id, email FROM employees WHERE email = ? AND status = 'active'`,
      [normalized]
    );
    if (!employee) return;

    const nowIso = new Date().toISOString();
    await sql.run(
      `UPDATE auth_recovery_codes SET status='expired' WHERE employee_id=? AND status='pending' AND expires_at IS NOT NULL AND expires_at < ?`,
      [employee.id, nowIso]
    ).catch(() => undefined);

    const expiresAt = isoAfter(REQUEST_TTL_MS);
    const pending = await sql.get<{ id: number }>(
      `SELECT id FROM auth_recovery_codes WHERE employee_id=? AND status='pending' ORDER BY id DESC LIMIT 1`,
      [employee.id]
    );
    if (pending) {
      await sql.run(
        `UPDATE auth_recovery_codes SET requested_at=${NOW}, expires_at=? WHERE id=? AND status='pending'`,
        [expiresAt, pending.id]
      );
      return;
    }
    await sql.run(
      `INSERT INTO auth_recovery_codes (employee_id, email, status, expires_at) VALUES (?, ?, 'pending', ?)`,
      [employee.id, employee.email, expiresAt]
    );
  },

  /** Owner view of recovery requests. Never returns hashes or plaintext codes. */
  async listRequests(limit = 100): Promise<RecoveryRequest[]> {
    const rows = await sql.all<RecoveryRow>(
      `SELECT r.*, e.full_name FROM auth_recovery_codes r
       LEFT JOIN employees e ON e.id = r.employee_id
       ORDER BY r.id DESC LIMIT ?`,
      [Math.max(1, Math.min(200, limit))]
    );
    return rows.map(toRequest);
  },

  /**
   * Owner converts a verified pending request into a single-use code.
   * The plaintext code is returned once and never stored or logged; only its
   * SHA-256 digest is persisted.
   */
  async issueCode(id: number, issuedBy = 'owner'): Promise<IssuedRecoveryCode | null> {
    if (!Number.isSafeInteger(id) || id < 1) return null;
    const row = await sql.get<RecoveryRow>(`SELECT * FROM auth_recovery_codes WHERE id=?`, [id]);
    if (!row || row.status !== 'pending' || isExpired(row.expires_at)) {
      if (row && row.status === 'pending' && isExpired(row.expires_at)) {
        await sql.run(`UPDATE auth_recovery_codes SET status='expired' WHERE id=? AND status='pending'`, [id]).catch(() => undefined);
      }
      return null;
    }

    const code = crypto.randomBytes(6).toString('base64url'); // 8 URL-safe characters, 48 bits of entropy
    const codeHash = sha256(code);
    const expiresAt = isoAfter(CODE_TTL_MS);
    const result = await sql.run(
      `UPDATE auth_recovery_codes
       SET code_hash=?, status='issued', issued_at=${NOW}, expires_at=?, issued_by=?, attempts=0
       WHERE id=? AND status='pending'`,
      [codeHash, expiresAt, issuedBy, id]
    );
    if (result.changes !== 1) return null;

    // Only one active code/request per employee at a time.
    await sql.run(
      `UPDATE auth_recovery_codes SET status='revoked', revoked_at=${NOW}
       WHERE employee_id=? AND id<>? AND status IN ('pending', 'issued')`,
      [row.employee_id, id]
    ).catch(() => undefined);

    return { id: Number(row.id), employeeId: Number(row.employee_id), email: row.email, code, expiresAt };
  },

  /** Owner revokes a pending request or an unexpired issued code. */
  async revokeCode(id: number): Promise<boolean> {
    if (!Number.isSafeInteger(id) || id < 1) return false;
    const result = await sql.run(
      `UPDATE auth_recovery_codes SET status='revoked', revoked_at=${NOW}
       WHERE id=? AND status IN ('pending', 'issued')`,
      [id]
    );
    return result.changes > 0;
  },

  /**
   * Atomic, single-use redemption. Verifies the code digest in constant time,
   * claims the row, resets the employee's password (bumping auth_version) and
   * revokes all of that employee's active sessions.
   */
  async redeem(email: string, code: string, newPassword: string): Promise<boolean> {
    const normalized = String(email || '').trim().toLowerCase();
    const supplied = String(code || '').trim();
    if (!normalized || !supplied || supplied.length > 64) return false;

    const row = await sql.get<RecoveryRow>(
      `SELECT * FROM auth_recovery_codes WHERE email=? AND status='issued' ORDER BY id DESC LIMIT 1`,
      [normalized]
    );
    if (!row) return false;
    if (isExpired(row.expires_at)) {
      await sql.run(`UPDATE auth_recovery_codes SET status='expired' WHERE id=? AND status='issued'`, [row.id]).catch(() => undefined);
      return false;
    }

    const attempts = Number(row.attempts || 0) + 1;
    const matches = safeEqualHash(sha256(supplied), String(row.code_hash || ''));
    if (!matches) {
      const status = attempts >= MAX_REDEEM_ATTEMPTS ? 'revoked' : 'issued';
      await sql.run(
        `UPDATE auth_recovery_codes SET attempts=?, status=? WHERE id=? AND status='issued'`,
        [attempts, status, row.id]
      ).catch(() => undefined);
      return false;
    }

    const claimed = await sql.run(
      `UPDATE auth_recovery_codes SET status='used', used_at=${NOW} WHERE id=? AND status='issued'`,
      [row.id]
    );
    if (claimed.changes !== 1) return false;

    const employee = await sql.get<{ id: number }>(
      `SELECT id FROM employees WHERE id=? AND status='active'`,
      [row.employee_id]
    );
    if (!employee) return false;
    const updated = await employees.resetPassword(employee.id, newPassword);
    if (!updated) return false;
    await authSessions.revokeAllForEmployee(employee.id, 'password_recovery', 'recovery');
    return true;
  },
};
