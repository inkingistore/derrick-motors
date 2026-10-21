import { normalizeName } from './crm-identity';

/**
 * Duplicate review for the internal CRM subsystem (OD-3, plan §6.6/§7.4).
 *
 * **Why this file exists separately from `services/discovery/dedupe.ts`.**
 * The discovery scorer is typed against `DiscoveredCandidate` / `DedupeExisting`
 * — shapes owned by the import subsystem, down to discovery-only fields such as
 * `source_price` and `images_json`. If the CRM reused it by adaptation, a change
 * to either subsystem's shapes would risk the other, and the CRM would carry a
 * dependency it has no business holding. OD-3 therefore chose a **small parallel
 * scorer**: it duplicates a little comparison logic to keep the two subsystems
 * independent. The rule both files share is the one that matters — **a probable
 * duplicate is flagged for a human, never merged and never silently dropped.**
 *
 * This module is **pure**. It scores and explains; it never writes, links,
 * merges or decides. The routers use its output as read-only evidence; the
 * existing flag/decide endpoints remain the only writers.
 *
 * Confidence ladder (first match wins), stated in the CRM's own terms:
 *   - `definite`  — a VIN present on both sides and equal. A VIN is one unit.
 *   - `probable`  — same make + model + year + variant (or same plate on a unit).
 *   - `possible`  — same make + model + year, corroborated by trim, a close
 *                   mileage reading, or a shared colour.
 *   - `none`      — anything weaker. Never surfaced as a candidate.
 */

export type DuplicateConfidence = 'definite' | 'probable' | 'possible' | 'none';

export interface DuplicateVerdict<T> {
  confidence: DuplicateConfidence;
  /** 0–1. Reported to the admin, not thresholded by callers. */
  score: number;
  /** The row this verdict is about, or null when nothing matched. */
  matched: T | null;
  /** Human-readable reasons, in order of weight. Empty for `none`. */
  reasons: string[];
}

/**
 * VIN normalization for the CRM, kept local so the CRM does not import the
 * discovery subsystem. Same rule as the discovery normalizer — uppercase, drop
 * separators and the letters I/O/Q (a real VIN never contains them), and refuse
 * anything shorter than 5 characters so a stray number is not identity evidence.
 */
export function normalizeVinForReview(raw: unknown): string | null {
  const text = String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-HJ-NPR-Z0-9]/g, '');
  return text.length >= 5 ? text : null;
}

function text(value: unknown): string | null {
  const normalized = normalizeName(value);
  return normalized || null;
}

/** The fields a model-level comparison needs. A subset of `VehicleModel`. */
export interface ReviewModel {
  id: number;
  make: string | null;
  model: string | null;
  modelYear: number | null;
  variant: string | null;
  trim: string | null;
  bodyStyle: string | null;
  powertrainType: string | null;
}

/** The fields a unit-level comparison needs. A subset of `PhysicalVehicle`. */
export interface ReviewVehicle {
  id: number;
  modelId: number;
  vin: string | null;
  plate: string | null;
  mileageKm: number | null;
  exteriorColor: string | null;
  interiorColor: string | null;
}

/**
 * Scores one model against another, from the perspective of a model that already
 * exists. Returns `none` as soon as make or model disagree, because a different
 * make or model is not a near-miss of the same car.
 */
export function scoreModelAgainst(
  subject: ReviewModel,
  other: ReviewModel
): { confidence: DuplicateConfidence; score: number; reasons: string[] } {
  const make = text(subject.make);
  const otherMake = text(other.make);
  if (!make || !otherMake || make !== otherMake) return { confidence: 'none', score: 0, reasons: [] };

  const model = text(subject.model);
  const otherModel = text(other.model);
  if (!model || !otherModel || model !== otherModel) return { confidence: 'none', score: 0, reasons: [] };

  const sameYear =
    subject.modelYear != null && other.modelYear != null && subject.modelYear === other.modelYear;
  const yearUnknown = subject.modelYear == null || other.modelYear == null;

  const sameVariant =
    !!text(subject.variant) && text(subject.variant) === text(other.variant);
  const sameTrim = !!text(subject.trim) && text(subject.trim) === text(other.trim);

  if (sameYear && sameVariant) {
    return { confidence: 'probable', score: 0.9, reasons: ['same make, model, year and variant'] };
  }

  // Weaker evidence needs corroboration, otherwise every base trim of a popular
  // model becomes a "possible duplicate" and the review queue is unusable.
  const reasons: string[] = [];
  let score = 0;

  if (sameYear) {
    score += 0.5;
    reasons.push('same make, model and year');
  } else if (yearUnknown) {
    score += 0.3;
    reasons.push('same make and model, year not stated');
  }

  if (sameTrim) {
    score += 0.2;
    reasons.push('same trim');
  }
  if (sameVariant) {
    score += 0.15;
    reasons.push('same variant');
  }
  if (text(subject.bodyStyle) && text(subject.bodyStyle) === text(other.bodyStyle)) {
    score += 0.05;
    reasons.push('same body style');
  }

  if (score >= 0.6) return { confidence: 'possible', score: Math.min(score, 0.89), reasons };
  return { confidence: 'none', score, reasons };
}

/**
 * Scores one unit against another on the same canonical model. Comparison is
 * restricted to the same `modelId`: two units of different models are not
 * duplicates of one another by construction.
 */
export function scoreVehicleAgainst(
  subject: ReviewVehicle,
  other: ReviewVehicle,
  options: { mileageToleranceKm?: number } = {}
): { confidence: DuplicateConfidence; score: number; reasons: string[] } {
  if (subject.modelId !== other.modelId) return { confidence: 'none', score: 0, reasons: [] };

  const vin = normalizeVinForReview(subject.vin);
  const otherVin = normalizeVinForReview(other.vin);
  if (vin && otherVin && vin === otherVin) {
    return { confidence: 'definite', score: 1, reasons: ['same VIN'] };
  }

  const plate = text(subject.plate);
  const otherPlate = text(other.plate);
  if (plate && otherPlate && plate === otherPlate) {
    return { confidence: 'probable', score: 0.85, reasons: ['same plate on the same model'] };
  }

  const tolerance = options.mileageToleranceKm ?? 500;
  const reasons: string[] = [];
  let score = 0;

  if (text(subject.exteriorColor) && text(subject.exteriorColor) === text(other.exteriorColor)) {
    score += 0.35;
    reasons.push('same exterior colour');
  }
  if (text(subject.interiorColor) && text(subject.interiorColor) === text(other.interiorColor)) {
    score += 0.15;
    reasons.push('same interior colour');
  }
  if (
    subject.mileageKm !== null &&
    other.mileageKm !== null &&
    Math.abs(subject.mileageKm - other.mileageKm) <= tolerance
  ) {
    score += 0.4;
    reasons.push(`mileage within ${tolerance} km on the same model`);
  }

  if (score >= 0.6) return { confidence: 'possible', score: Math.min(score, 0.89), reasons };
  return { confidence: 'none', score, reasons };
}

/**
 * Scores `subject` against every `others` entry and returns the strongest match.
 * Ties break on the lower id so a verdict is deterministic across runs.
 */
function strongest<T>(
  subject: T,
  others: T[],
  score: (a: T, b: T) => { confidence: DuplicateConfidence; score: number; reasons: string[] },
  idOf: (row: T) => number
): DuplicateVerdict<T> {
  let best: DuplicateVerdict<T> = { confidence: 'none', score: 0, matched: null, reasons: [] };

  for (const other of others) {
    if (idOf(other) === idOf(subject)) continue;
    const verdict = score(subject, other);
    if (verdict.confidence === 'definite') return { ...verdict, matched: other };
    if (verdict.confidence === 'none') continue;
    const better =
      verdict.score > best.score ||
      (verdict.score === best.score && best.matched !== null && idOf(other) < idOf(best.matched));
    if (better) best = { ...verdict, matched: other };
  }

  return best;
}

/** The strongest model-level duplicate verdict for `subject` among `others`. */
export function bestModelMatch(subject: ReviewModel, others: ReviewModel[]): DuplicateVerdict<ReviewModel> {
  return strongest(subject, others, scoreModelAgainst, (m) => m.id);
}

/** The strongest unit-level duplicate verdict for `subject` among `others`. */
export function bestVehicleMatch(
  subject: ReviewVehicle,
  others: ReviewVehicle[],
  options: { mileageToleranceKm?: number } = {}
): DuplicateVerdict<ReviewVehicle> {
  return strongest(subject, others, (a, b) => scoreVehicleAgainst(a, b, options), (v) => v.id);
}

/** Whether a verdict is strong enough to put in front of an admin. */
export function isReviewable(verdict: { confidence: DuplicateConfidence }): boolean {
  return verdict.confidence === 'definite' || verdict.confidence === 'probable' || verdict.confidence === 'possible';
}
