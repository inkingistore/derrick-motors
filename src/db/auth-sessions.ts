import crypto from 'crypto';
import { sql } from './connection';
import { newPublicId } from '../services/crm-identity';

export type AuthSessionStatus = 'active' | 'logged_out' | 'expired' | 'revoked';

export interface AuthSessionRecord {
  id: number;
  principalType: 'owner' | 'employee';
  principalId: string;
  employeeId: number | null;
  email: string | null;
  role: string | null;
  deviceType: string | null;
  os: string | null;
  browser: string | null;
  ipAddress: string | null;
  status: AuthSessionStatus;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string | null;
  loggedOutAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
  current?: boolean;
}

export interface AuthLoginEvent {
  id: number;
  principalType: string | null;
  principalId: string | null;
  employeeId: number | null;
  email: string | null;
  success: boolean;
  failureReason: string | null;
  ipAddress: string | null;
  deviceType: string | null;
  os: string | null;
  browser: string | null;
  createdAt: string;
}

const NOW = sql.nowExpr;
const TOUCH_INTERVAL_MS = 60_000;
const lastTouchAt = new Map<string, number>();

function hashSid(sid: string): string {
  return crypto.createHash('sha256').update(String(sid)).digest('hex');
}

export function createSessionId(): string {
  return `sess_${newPublicId('s')}_${crypto.randomBytes(18).toString('hex')}`;
}

export function parseUserAgent(uaRaw: string | null | undefined): { deviceType: string; os: string; browser: string } {
  const ua = String(uaRaw || '');
  const lower = ua.toLowerCase();
  const os = /windows nt/.test(lower) ? 'Windows'
    : /android/.test(lower) ? 'Android'
    : /iphone|ipad|ipod|ios/.test(lower) ? 'iOS'
    : /mac os x|macintosh/.test(lower) ? 'macOS'
    : /linux/.test(lower) ? 'Linux'
    : 'Unknown';
  const browser = /edg\//.test(lower) ? 'Edge'
    : /opr\//.test(lower) || /opera/.test(lower) ? 'Opera'
    : /chrome\//.test(lower) && !/edg\//.test(lower) ? 'Chrome'
    : /firefox\//.test(lower) ? 'Firefox'
    : /safari\//.test(lower) && !/chrome\//.test(lower) ? 'Safari'
    : ua ? 'Other' : 'Unknown';
  const deviceType = /ipad|tablet/.test(lower) ? 'Tablet'
    : /mobi|iphone|android.*mobile/.test(lower) ? 'Mobile'
    : 'Desktop';
  return { deviceType, os, browser };
}

function maskIp(ip: string | null | undefined): string | null {
  const raw = String(ip || '').trim();
  if (!raw) return null;
  if (raw.includes('.')) {
    const parts = raw.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.0`;
  }
  if (raw.includes(':')) {
    const parts = raw.split(':').filter(Boolean);
    return parts.slice(0, 3).join(':') + ':*';
  }
  return raw;
}

function rowToSession(r: any, currentHash?: string): AuthSessionRecord {
  return {
    id: Number(r.id),
    current: currentHash ? r.sid_hash === currentHash : false,
    principalType: r.principal_type === 'owner' ? 'owner' : 'employee',
    principalId: String(r.principal_id || ''),
    employeeId: r.employee_id == null ? null : Number(r.employee_id),
    email: r.email ?? null,
    role: r.role ?? null,
    deviceType: r.device_type ?? null,
    os: r.os ?? null,
    browser: r.browser ?? null,
    ipAddress: r.ip_address ?? null,
    status: (r.status as AuthSessionStatus) || 'active',
    createdAt: String(r.created_at || ''),
    lastSeenAt: String(r.last_seen_at || ''),
    expiresAt: r.expires_at ?? null,
    loggedOutAt: r.logged_out_at ?? null,
    revokedAt: r.revoked_at ?? null,
    revokedBy: r.revoked_by ?? null,
    revokeReason: r.revoke_reason ?? null,
  };
}

function rowToEvent(r: any): AuthLoginEvent {
  return {
    id: Number(r.id),
    principalType: r.principal_type ?? null,
    principalId: r.principal_id ?? null,
    employeeId: r.employee_id == null ? null : Number(r.employee_id),
    email: r.email ?? null,
    success: !!Number(r.success),
    failureReason: r.failure_reason ?? null,
    ipAddress: r.ip_address ?? null,
    deviceType: r.device_type ?? null,
    os: r.os ?? null,
    browser: r.browser ?? null,
    createdAt: String(r.created_at || ''),
  };
}

export const authSessions = {
  async create(input: { sid: string; principalType: 'owner' | 'employee'; principalId: string; employeeId?: number | null; email?: string | null; role?: string | null; ip?: string | null; userAgent?: string | null; expiresAt?: string | null; }): Promise<void> {
    const meta = parseUserAgent(input.userAgent);
    const sidHash = hashSid(input.sid);
    lastTouchAt.set(sidHash, Date.now());
    if (lastTouchAt.size > 5000) {
      const cutoff = Date.now() - TOUCH_INTERVAL_MS;
      for (const [key, ts] of lastTouchAt) if (ts < cutoff) lastTouchAt.delete(key);
    }
    await sql.run(
      `INSERT INTO auth_sessions (sid_hash, principal_type, principal_id, employee_id, email, role, device_type, os, browser, ip_address, user_agent, status, expires_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?, 'active', ?)`,
      [sidHash, input.principalType, input.principalId, input.employeeId ?? null, input.email ?? null, input.role ?? null, meta.deviceType, meta.os, meta.browser, maskIp(input.ip), String(input.userAgent || '').slice(0, 500) || null, input.expiresAt ?? null]
    );
  },

  async touch(sid: string): Promise<void> {
    const sidHash = hashSid(sid);
    const now = Date.now();
    const prev = lastTouchAt.get(sidHash) || 0;
    if (now - prev < TOUCH_INTERVAL_MS) return;
    lastTouchAt.set(sidHash, now);
    await sql.run(`UPDATE auth_sessions SET last_seen_at=${NOW} WHERE sid_hash=? AND status='active'`, [sidHash]).catch(() => undefined);
  },

  async isActive(sid: string): Promise<boolean> {
    const sidHash = hashSid(sid);
    const row = await sql.get<{ status: string; expires_at: string | null }>(`SELECT status, expires_at FROM auth_sessions WHERE sid_hash=?`, [sidHash]);
    if (!row) return false;
    if (row.status !== 'active') return false;
    if (row.expires_at) {
      const exp = Date.parse(row.expires_at);
      if (Number.isFinite(exp) && exp < Date.now()) {
        await sql.run(`UPDATE auth_sessions SET status='expired' WHERE sid_hash=? AND status='active'`, [sidHash]).catch(() => undefined);
        return false;
      }
    }
    return true;
  },

  async revoke(sid: string, reason = 'logout', revokedBy?: string | null): Promise<boolean> {
    const sidHash = hashSid(sid);
    lastTouchAt.delete(sidHash);
    const result = await sql.run(
      `UPDATE auth_sessions SET status='logged_out', logged_out_at=${NOW}, revoked_at=${NOW}, revoked_by=?, revoke_reason=? WHERE sid_hash=? AND status='active'`,
      [revokedBy ?? null, reason, sidHash]
    );
    return result.changes > 0;
  },

  async revokeById(id: number, reason = 'admin_revoke', revokedBy?: string | null): Promise<boolean> {
    const result = await sql.run(
      `UPDATE auth_sessions SET status='revoked', revoked_at=${NOW}, revoked_by=?, revoke_reason=? WHERE id=? AND status='active'`,
      [revokedBy ?? null, reason, id]
    );
    return result.changes > 0;
  },

  async revokeAllForEmployee(employeeId: number, reason = 'admin_revoke_all', revokedBy?: string | null): Promise<number> {
    const result = await sql.run(
      `UPDATE auth_sessions SET status='revoked', revoked_at=${NOW}, revoked_by=?, revoke_reason=? WHERE employee_id=? AND status='active'`,
      [revokedBy ?? null, reason, employeeId]
    );
    return result.changes;
  },

  async revokeAllForPrincipal(principalType: 'owner' | 'employee', principalId: string, reason = 'admin_revoke_all', revokedBy?: string | null): Promise<number> {
    const result = await sql.run(
      `UPDATE auth_sessions SET status='revoked', revoked_at=${NOW}, revoked_by=?, revoke_reason=? WHERE principal_type=? AND principal_id=? AND status='active'`,
      [revokedBy ?? null, reason, principalType, principalId]
    );
    return result.changes;
  },

  async listForAdmin(limit = 200, currentSid?: string | null): Promise<AuthSessionRecord[]> {
    const rows = await sql.all<any>(`SELECT * FROM auth_sessions ORDER BY id DESC LIMIT ?`, [Math.max(1, Math.min(500, limit))]);
    const currentHash = currentSid ? hashSid(currentSid) : undefined;
    return rows.map((r) => rowToSession(r, currentHash));
  },

  async listForEmployee(employeeId: number, limit = 50, currentSid?: string | null): Promise<AuthSessionRecord[]> {
    const rows = await sql.all<any>(`SELECT * FROM auth_sessions WHERE employee_id=? ORDER BY id DESC LIMIT ?`, [employeeId, Math.max(1, Math.min(200, limit))]);
    const currentHash = currentSid ? hashSid(currentSid) : undefined;
    return rows.map((r) => rowToSession(r, currentHash));
  },

  async logLoginEvent(input: { principalType?: string | null; principalId?: string | null; employeeId?: number | null; email?: string | null; success: boolean; failureReason?: string | null; ip?: string | null; userAgent?: string | null; }): Promise<void> {
    const meta = parseUserAgent(input.userAgent);
    await sql.run(
      `INSERT INTO auth_login_events (principal_type, principal_id, employee_id, email, success, failure_reason, ip_address, user_agent, device_type, os, browser)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [input.principalType ?? null, input.principalId ?? null, input.employeeId ?? null, input.email ?? null, input.success ? 1 : 0, input.failureReason ?? null, maskIp(input.ip), String(input.userAgent || '').slice(0, 500) || null, meta.deviceType, meta.os, meta.browser]
    ).catch(() => undefined);
  },

  async listLoginEvents(limit = 100): Promise<AuthLoginEvent[]> {
    const rows = await sql.all<any>(`SELECT * FROM auth_login_events ORDER BY id DESC LIMIT ?`, [Math.max(1, Math.min(500, limit))]);
    return rows.map(rowToEvent);
  },
};
