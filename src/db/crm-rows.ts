/**
 * Shared row mapping for the internal subsystem's repositories.
 *
 * Every repository below reads the same kinds of column: snake_case names,
 * nullable text, nullable integers, and an integer used as a boolean. Mapping
 * each of those in one place means the repositories stay readable and — more
 * importantly — a null is never quietly turned into a wrong value like `0`.
 *
 * The deliberate rule: **a missing column stays `null`, never `''` or `0`.**
 * An asking price that silently became 0 would be a false claim about what a
 * dealer quoted, which is exactly the failure `crm-validation.ts` exists to
 * prevent on the way in.
 */

export function toText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

export function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function toRequiredNumber(value: unknown, fallback = 0): number {
  const n = toNumber(value);
  return n === null ? fallback : n;
}

export function toRequiredText(value: unknown, fallback = ''): string {
  const s = toText(value);
  return s === null || s === '' ? fallback : s;
}

export function toBool(value: unknown): boolean {
  return value === 1 || value === true || value === '1';
}

/** Normalizes an enum column to a known member, or a stated default. */
export function toEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  const s = String(value ?? '');
  return (allowed as readonly string[]).includes(s) ? (s as T) : fallback;
}

/** Normalizes a nullable enum column. An unknown value becomes `null`, not a guess. */
export function toNullableEnum<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value);
  return (allowed as readonly string[]).includes(s) ? (s as T) : null;
}

/** True when the row is archived (`archived_at` set). */
export function isArchived(value: unknown): boolean {
  return value !== null && value !== undefined && String(value) !== '';
}

/**
 * Builds a `SET` fragment from a patch, ignoring keys the caller did not send.
 *
 * Returns both the SQL fragment and the bound values, so a repository update
 * cannot accidentally write `col = NULL` for a field the caller never mentioned
 * — the classic "silent clear" a partial update must avoid.
 */
export function buildSet(
  patch: Record<string, unknown>,
  columns: Record<string, true>
): { sql: string; values: Array<string | number | null> } {
  const parts: string[] = [];
  const values: Array<string | number | null> = [];
  for (const [key, value] of Object.entries(patch)) {
    if (!columns[key]) continue;
    if (value === undefined) continue;
    parts.push(`${key} = ?`);
    if (value === null) values.push(null);
    else if (typeof value === 'boolean') values.push(value ? 1 : 0);
    else values.push(value as string | number);
  }
  return { sql: parts.join(', '), values };
}
