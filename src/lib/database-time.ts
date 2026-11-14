/**
 * SQLite datetime('now') and the Postgres driver's nowExpr are stored as
 * timezone-less UTC strings. Parse those explicitly as UTC instead of relying
 * on the host machine's local timezone (which differs between Windows, Vercel
 * and developer laptops). ISO timestamps with an explicit zone are preserved.
 */
export function databaseTimestampMs(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  const trimmed = String(value).trim();
  if (!trimmed) return Number.NaN;
  const iso = trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T');
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso);
  return new Date(hasZone ? iso : `${iso}Z`).getTime();
}

export function isWithinWindow(value: string | null | undefined, windowMs: number, now = Date.now()): boolean {
  const timestamp = databaseTimestampMs(value);
  const elapsed = now - timestamp;
  return Number.isFinite(timestamp) && elapsed >= 0 && elapsed < windowMs;
}
