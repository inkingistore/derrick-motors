import type { DiscoveredCandidate } from './types';
import { normalizeVin } from './normalize';

export { normalizeVin };

/**
 * Duplicate detection.
 *
 * The rule that shapes this whole file: **a probable duplicate is flagged, never
 * merged and never created as a second record.** Two sources listing the same
 * physical car is the normal case on the web, and an importer that silently
 * creates a second draft makes the administrator price one car twice. So we
 * decide a confidence, record why, and hand the decision to a human.
 *
 * Confidence ladder (first match wins):
 *   - `definite`  — VIN present on both sides and equal. A VIN identifies one unit.
 *   - `probable`  — identical make + model + year + variant.
 *   - `possible`  — identical make + model + year, plus corroboration from an
 *                   image, a matching source price, or a close mileage reading.
 *   - `none`      — anything weaker.
 *
 * Model years and names are compared after aggressive normalization, because
 * sources disagree on punctuation and capitalization far more often than they
 * disagree on facts.
 */

export type DuplicateConfidence = 'definite' | 'probable' | 'possible' | 'none';

export interface DuplicateVerdict {
  confidence: DuplicateConfidence;
  /** 0–1; not thresholded by callers, just reported in the admin UI. */
  score: number;
  matchedId: number | null;
  reasons: string[];
}

export interface DedupeExisting {
  id: number;
  make: string | null;
  model: string | null;
  model_year: number | null;
  variant: string | null;
  vin?: string | null;
  images_json?: string | null;
  source_url?: string | null;
  source_price?: number | null;
  source_currency?: string | null;
  mileage_km?: number | null;
}

/** Lowercase, strip punctuation, collapse whitespace — for comparing names. */
export function normalizeName(value: unknown): string | null {
  const text = String(value ?? '')
    .toLowerCase()
    .replace(/[\u3000\u00a0]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text || null;
}

/** VINs are compared through the shared normalizer in `normalize.ts`. */

/**
 * Reduces an image URL to a fingerprint that survives CDN resizing.
 *
 * The same photograph is served at `/hero.jpg?w=800` and `/hero_800x600.jpg`
 * with equal confidence, so the query string and the trailing size token are
 * dropped before comparison. This is intentionally a URL-level identity, not a
 * perceptual one: perceptual hashing needs the pixels, which we only have when
 * image download is enabled and permitted, and pretending otherwise would make
 * the detector look stronger than it is.
 */
export function imageFingerprint(url: string): string | null {
  try {
    const parsed = new URL(url, 'https://placeholder.invalid');
    let path = parsed.pathname.toLowerCase();
    path = path.replace(/_\d{2,4}x\d{2,4}(?=\.[a-z]+$)/, '');
    path = path.replace(/[-_](thumb|small|medium|large|preview|w\d+)(?=\.[a-z]+$)/, '');
    const name = path.split('/').filter(Boolean).pop();
    return name || null;
  } catch {
    return null;
  }
}

export function imageFingerprints(...sources: Array<string[] | string | null | undefined>): Set<string> {
  const out = new Set<string>();
  for (const source of sources) {
    if (!source) continue;
    if (Array.isArray(source)) {
      for (const url of source) {
        const fp = imageFingerprint(String(url));
        if (fp) out.add(fp);
      }
      continue;
    }
    // A stored `images_json` string.
    try {
      const parsed = JSON.parse(String(source)) as unknown;
      if (Array.isArray(parsed)) {
        for (const url of parsed) {
          const fp = imageFingerprint(String(url));
          if (fp) out.add(fp);
        }
      }
    } catch {
      const fp = imageFingerprint(String(source));
      if (fp) out.add(fp);
    }
  }
  return out;
}

function shareImage(left: Set<string>, right: Set<string>): boolean {
  if (!left.size || !right.size) return false;
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  for (const fp of small) {
    if (large.has(fp)) return true;
  }
  return false;
}

/** Prices are "close" at 2%, which absorbs FX rounding between mirrors of a listing. */
function priceClose(a: number | null | undefined, b: number | null | undefined): boolean {
  if (a == null || b == null) return false;
  if (a === b) return true;
  const diff = Math.abs(a - b);
  return diff / Math.max(Math.abs(a), Math.abs(b)) <= 0.02;
}

/** Mileage readings are "close" within 500 km, which absorbs odometer rounding. */
function mileageClose(a: number | null | undefined, b: number | null | undefined): boolean {
  if (a == null || b == null) return false;
  return Math.abs(a - b) <= 500;
}

/**
 * Scores one candidate against one existing record.
 *
 * Only identity fields that both sides actually state participate. A candidate
 * with no make is never scored as a duplicate of anything, because "missing
 * make" is not a fact about the car.
 */
export function scoreAgainst(
  candidate: DiscoveredCandidate,
  existing: DedupeExisting
): { confidence: DuplicateConfidence; score: number; reasons: string[] } {
  const reasons: string[] = [];

  const candidateVin = normalizeVin(candidate.vin);
  const existingVin = normalizeVin(existing.vin);
  if (candidateVin && existingVin && candidateVin === existingVin) {
    return { confidence: 'definite', score: 1, reasons: ['vin-match'] };
  }

  const make = normalizeName(candidate.make);
  const existingMake = normalizeName(existing.make);
  if (!make || !existingMake || make !== existingMake) {
    return { confidence: 'none', score: 0, reasons: [] };
  }

  const model = normalizeName(candidate.model);
  const existingModel = normalizeName(existing.model);
  if (!model || !existingModel || model !== existingModel) {
    return { confidence: 'none', score: 0, reasons: [] };
  }

  const sameYear = candidate.modelYear != null && existing.model_year != null && candidate.modelYear === existing.model_year;
  const yearUnknown = candidate.modelYear == null || existing.model_year == null;

  const variant = normalizeName(candidate.variant);
  const existingVariant = normalizeName(existing.variant);
  const sameVariant = !!variant && !!existingVariant && variant === existingVariant;

  if (sameYear && sameVariant) {
    return { confidence: 'probable', score: 0.9, reasons: ['make-model-year-variant'] };
  }

  // Weaker evidence needs corroboration before it is worth an administrator's
  // attention, otherwise every base trim of a popular model becomes a "possible
  // duplicate" and the review queue is unusable.
  const candidateImages = imageFingerprints(candidate.images);
  const existingImages = imageFingerprints(existing.images_json);
  const sameImage = shareImage(candidateImages, existingImages);

  const samePrice =
    priceClose(candidate.sourcePrice, existing.source_price) &&
    (candidate.sourceCurrency ?? '') === (existing.source_currency ?? '');
  const closeMileage = mileageClose(candidate.mileageKm ?? null, existing.mileage_km ?? null);

  let score = 0;
  if (sameYear) {
    score += 0.5;
    reasons.push('make-model-year');
  } else if (yearUnknown) {
    score += 0.3;
    reasons.push('make-model-year-unknown');
  }

  if (sameImage) {
    score += 0.25;
    reasons.push('shared-image');
  }
  if (samePrice) {
    score += 0.15;
    reasons.push('matching-source-price');
  }
  if (closeMileage) {
    score += 0.1;
    reasons.push('close-mileage');
  }
  if (sameVariant) {
    score += 0.1;
    reasons.push('same-variant');
  }

  if (score >= 0.6) return { confidence: 'possible', score: Math.min(score, 0.89), reasons };
  return { confidence: 'none', score, reasons };
}

/**
 * Scores a candidate against every known record and returns the strongest match.
 *
 * A `definite` verdict short-circuits: there is no point comparing further once
 * a VIN agrees. Otherwise the highest-scoring candidate wins, with the lower id
 * breaking ties so the verdict is deterministic across runs.
 */
export function findDuplicate(
  candidate: DiscoveredCandidate,
  existing: DedupeExisting[],
  options: { excludeId?: number | null } = {}
): DuplicateVerdict {
  let best: DuplicateVerdict = { confidence: 'none', score: 0, matchedId: null, reasons: [] };

  for (const row of existing) {
    if (options.excludeId != null && row.id === options.excludeId) continue;
    const verdict = scoreAgainst(candidate, row);
    if (verdict.confidence === 'definite') {
      return { ...verdict, matchedId: row.id };
    }
    if (verdict.confidence === 'none') continue;
    if (verdict.score > best.score || (verdict.score === best.score && best.matchedId != null && row.id < best.matchedId)) {
      best = { ...verdict, matchedId: row.id };
    }
  }

  return best;
}

/** Whether a verdict is strong enough to withhold a new record pending review. */
export function isFlagged(verdict: DuplicateVerdict): boolean {
  return verdict.confidence === 'definite' || verdict.confidence === 'probable' || verdict.confidence === 'possible';
}
