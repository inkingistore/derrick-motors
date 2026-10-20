/**
 * Shared validation for the internal dealer/offer subsystem.
 *
 * Deliberately unlike `POST /api/cars`, which silently drops unknown fields and
 * coerces an invalid price to 0: here every field is checked and anything
 * unrecognised is rejected with a 400. A silent default on internal data is a
 * wrong record waiting to happen — an asking price that quietly became 0 is a
 * lie about what a dealer quoted.
 */

/** A validation failure the route layer turns into a 400. */
export class ValidationError extends Error {
  readonly field?: string;
  constructor(message: string, field?: string) {
    super(message);
    this.name = 'ValidationError';
    this.field = field;
  }
}

export type EnumValues<T extends string> = readonly T[];

export function isEnumValue<T extends string>(values: EnumValues<T>, v: unknown): v is T {
  return typeof v === 'string' && (values as readonly string[]).includes(v);
}

/** Requires a value to be one of an allow-list. Blank/undefined is refused. */
export function requireEnum<T extends string>(values: EnumValues<T>, v: unknown, field: string): T {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!isEnumValue(values, s)) {
    throw new ValidationError(`${field} must be one of: ${values.join(', ')}`, field);
  }
  return s;
}

/** Optional enum: `undefined`/`null`/`''` means "clear the field". */
export function optionalEnum<T extends string>(values: EnumValues<T>, v: unknown, field: string): T | null {
  if (v === undefined || v === null || v === '') return null;
  return requireEnum(values, v, field);
}

export function requireText(v: unknown, field: string, max = 500): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new ValidationError(`${field} is required`, field);
  if (s.length > max) throw new ValidationError(`${field} must be at most ${max} characters`, field);
  return s;
}

export function optionalText(v: unknown, field: string, max = 2000): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  if (!s) return null;
  if (s.length > max) throw new ValidationError(`${field} must be at most ${max} characters`, field);
  return s;
}

/** Whole, non-negative integer, or null when unset. Rejects decimals. */
export function optionalInt(v: unknown, field: string): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  if (!Number.isFinite(n)) throw new ValidationError(`${field} must be a whole number`, field);
  if (!Number.isInteger(n)) throw new ValidationError(`${field} must be a whole number, not a decimal`, field);
  return n;
}

/**
 * Money in Rwandan francs: a whole number, never minor units, never negative.
 * RWF has no subdivision, and the whole catalog already treats prices as whole
 * numbers — so a decimal here would disagree with every existing formatter.
 */
export function optionalMoney(v: unknown, field: string): number | null {
  const n = optionalInt(v, field);
  if (n !== null && n < 0) throw new ValidationError(`${field} cannot be negative`, field);
  return n;
}

export function requireMoneyPositive(v: unknown, field: string): number {
  const n = optionalMoney(v, field);
  if (n === null || n <= 0) throw new ValidationError(`${field} must be greater than zero`, field);
  return n;
}

/** A plausible model year, or null. Rejects years no car could have. */
export function optionalYear(v: unknown, field = 'model_year'): number | null {
  const n = optionalInt(v, field);
  if (n === null) return null;
  const maxYear = new Date().getFullYear() + 2;
  if (n < 1900 || n > maxYear) {
    throw new ValidationError(`${field} must be between 1900 and ${maxYear}`, field);
  }
  return n;
}

/** `http(s)` only. No other scheme is ever stored. */
export function optionalUrl(v: unknown, field: string): string | null {
  const s = optionalText(v, field, 2000);
  if (s === null) return null;
  let parsed: URL;
  try {
    parsed = new URL(s);
  } catch {
    throw new ValidationError(`${field} must be a valid http(s) URL`, field);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ValidationError(`${field} must be an http(s) URL`, field);
  }
  return parsed.toString();
}

export function requireBool(v: unknown, field: string): boolean {
  if (v === true || v === 1 || v === '1' || v === 'true' || v === 'on') return true;
  if (v === false || v === 0 || v === '0' || v === 'false' || v === 'off' || v === undefined || v === null) {
    return false;
  }
  throw new ValidationError(`${field} must be a boolean`, field);
}

/**
 * Rejects any key not in the allow-list.
 *
 * This is the inverse of the existing cars route, which drops unknown fields.
 * Dropping is how a field goes missing without anyone noticing; refusing makes
 * the caller fix their request.
 */
export function rejectUnknownFields(body: Record<string, unknown>, allowed: readonly string[]): void {
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  if (unknown.length) {
    throw new ValidationError(`Unknown field(s): ${unknown.join(', ')}`);
  }
}

/** Reads the request body defensively — Express may hand us anything. */
export function bodyOf(input: unknown): Record<string, unknown> {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  return {};
}
