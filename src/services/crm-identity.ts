import crypto from 'node:crypto';

/**
 * Identity helpers for the internal subsystem.
 *
 * The one idea this file exists to keep straight: **identity is normalized text
 * used to find candidates, never a constraint that merges records.** Every key
 * produced here is advisory. Two rows with the same key are a reason to open a
 * review screen, not a reason to treat them as the same car.
 */

/** Lowercase, collapse whitespace and strip punctuation used decoratively. */
export function normalizeName(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * The candidate key: make + model + year, joined.
 *
 * Deliberately does NOT include variant or trim. That is the point — the key
 * groups *neighbours* so a reviewer is shown "Qin Plus 2023" and "Qin Plus Plus
 * 2023" together. Variant and trim are compared downstream by the reviewer and
 * by the duplicate scorer, never folded into a merge.
 */
export function dedupeKeyOf(parts: { make?: unknown; model?: unknown; modelYear?: unknown }): string {
  const year = parts.modelYear === null || parts.modelYear === undefined ? '' : String(parts.modelYear);
  return [normalizeName(parts.make), normalizeName(parts.model), year].join('|');
}

/** An opaque, non-semantic identifier. Makes no claim about what the row is. */
export function newPublicId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(9).toString('hex')}`;
}

/**
 * The next internal reference for a physical vehicle, in the `DM-<year>-<n>`
 * shape.
 *
 * This is a serial number for talking about a specific car, not an identity
 * claim — two references never imply two different cars, and matching them is
 * not evidence of anything. The caller supplies the current maximum so the
 * sequence is decided by the database, not by this function.
 */
export function formatInternalRef(year: number, sequence: number): string {
  return `DM-${year}-${String(sequence).padStart(6, '0')}`;
}

/** Parses the numeric tail of an `internal_ref`, or 0 when it is not one. */
export function internalRefSequence(ref: unknown): number {
  const m = String(ref ?? '').match(/^DM-\d{4}-(\d+)$/);
  return m ? Number(m[1]) : 0;
}
