import { sql } from '../db/connection';

/**
 * DB-backed rate limiting.
 *
 * Lives in the database rather than memory so it behaves the same on a single
 * Node process and across serverless instances (Vercel), where a per-instance
 * counter would let the limit be multiplied by the number of warm instances.
 *
 * The upsert runs on both backends: `excluded` is the proposed row in SQLite
 * and Postgres alike, so a failed attempt either increments the count within
 * the current window or resets the window to 1.
 */
export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  count: number;
}

export async function consumeRateLimit(
  key: string,
  maxAttempts: number,
  windowMs: number
): Promise<RateLimitResult> {
  const windowStart = Math.floor(Date.now() / windowMs).toString();

  // Target-table columns are qualified (`rate_limits.*`) on purpose: Postgres
  // rejects bare `window_start` here with "column reference is ambiguous"
  // (it can mean the row being updated or the column being SET), while SQLite
  // accepts both forms. Qualifying keeps one statement valid on both engines —
  // otherwise rate limiting silently stops working the moment the app runs
  // against Supabase.
  await sql.run(
    `INSERT INTO rate_limits (key, count, window_start) VALUES (?, 1, ?)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN rate_limits.window_start = excluded.window_start
                    THEN rate_limits.count + 1 ELSE 1 END,
       window_start = CASE WHEN rate_limits.window_start = excluded.window_start
                           THEN rate_limits.window_start ELSE excluded.window_start END`,
    [key, windowStart]
  );

  // Best-effort sweep of expired windows (keeps the table bounded).
  await sql.run(`DELETE FROM rate_limits WHERE window_start < ?`, [windowStart]).catch(() => {});

  const row = await sql.get<{ count: number | bigint }>(
    'SELECT count FROM rate_limits WHERE key = ?',
    [key]
  );
  const count = Number(row?.count ?? 1);
  return { allowed: count <= maxAttempts, remaining: Math.max(0, maxAttempts - count), count };
}

/**
 * Client IP, honouring the trusted proxy (Vercel) only.
 *
 * We deliberately do NOT parse `x-forwarded-for` ourselves: a client can spoof
 * that header to rotate identities and bypass rate limits. Instead we rely on
 * Express's `req.ip`, which is computed from `trust proxy` and ignores
 * client-supplied entries beyond the trusted proxy hop. Falls back to the
 * socket address when `req.ip` is unavailable (local dev, tests).
 */
export function clientIp(req: { ip?: string; socket: { remoteAddress?: string } }): string {
  if (req.ip && req.ip.trim()) return req.ip.trim();
  return req.socket?.remoteAddress || 'unknown';
}