import { describe, it, expect } from 'vitest';
import {
  findDuplicate,
  imageFingerprint,
  imageFingerprints,
  isFlagged,
  normalizeName,
  normalizeVin,
  scoreAgainst,
  type DedupeExisting,
} from '../services/discovery/dedupe';
import type { DiscoveredCandidate } from '../services/discovery/types';

/**
 * Duplicate detection carries the single most expensive failure mode in the
 * importer: if it is too lax the administrator prices the same physical car
 * twice, and if it is too eager two genuinely different cars collapse into one.
 * These tests pin down both directions.
 */

function candidate(overrides: Partial<DiscoveredCandidate> = {}): DiscoveredCandidate {
  return {
    make: 'BYD',
    model: 'Yuan Plus',
    variant: 'Flagship',
    modelYear: 2023,
    vin: null,
    powertrainType: 'BEV',
    vehicleCondition: null,
    bodyStyle: 'SUV',
    drivetrain: null,
    transmission: null,
    mileageKm: null,
    batteryCapacityKwh: 60.5,
    electricRangeKm: 430,
    motorPowerKw: 150,
    chargingSpecifications: null,
    exteriorColor: null,
    interiorColor: null,
    seatCount: null,
    sourcePrice: 150000,
    sourceCurrency: 'CNY',
    availabilityStatus: 'export_listing',
    images: ['https://cdn.example.com/photos/yuan-plus-front_800x600.jpg'],
    imageAttribution: null,
    sourceKey: 'test-source',
    sourceName: 'Test Source',
    sourceUrl: 'https://example.com/car/1',
    externalId: '1',
    sourceTitle: '2023 BYD Yuan Plus Flagship',
    sourceText: null,
    sourceLanguage: 'en',
    ...overrides,
  };
}

function existing(overrides: Partial<DedupeExisting> = {}): DedupeExisting {
  return {
    id: 1,
    make: 'BYD',
    model: 'Yuan Plus',
    model_year: 2023,
    variant: 'Flagship',
    vin: null,
    images_json: null,
    source_price: null,
    source_currency: null,
    mileage_km: null,
    ...overrides,
  };
}

describe('normalizeName', () => {
  it('folds case, punctuation and spacing so sources can disagree harmlessly', () => {
    expect(normalizeName('BYD  Yuan-Plus')).toBe('byd yuan plus');
    expect(normalizeName('奔驰')).toBe('奔驰');
    expect(normalizeName('   ')).toBeNull();
    expect(normalizeName(undefined)).toBeNull();
  });
});

describe('normalizeVin', () => {
  it('keeps a real VIN and strips separators', () => {
    expect(normalizeVin('lgxce6cb0p0123456')).toBe('LGXCE6CB0P0123456');
  });

  it('rejects anything too short to identify one vehicle', () => {
    expect(normalizeVin('1234')).toBeNull();
    expect(normalizeVin('')).toBeNull();
    expect(normalizeVin(null)).toBeNull();
  });

  it('drops I, O and Q, which never appear in a real VIN', () => {
    expect(normalizeVin('LGXCE6CB0P012I456')).toBe('LGXCE6CB0P012456');
  });
});

describe('imageFingerprint', () => {
  it('ignores the query string and a resized filename', () => {
    expect(imageFingerprint('https://cdn.example.com/a/hero.jpg?w=800')).toBe('hero.jpg');
    expect(imageFingerprint('https://cdn.example.com/a/hero_800x600.jpg')).toBe('hero.jpg');
    expect(imageFingerprint('https://cdn.example.com/a/hero.jpg')).toBe('hero.jpg');
  });

  it('resolves a relative image path, and returns null when there is nothing to read', () => {
    expect(imageFingerprint('/photos/front_800x600.jpg')).toBe('front.jpg');
    // A relative URL is resolved against a placeholder origin, which is what a
    // source's own `src` attribute needs; an empty string has no filename.
    expect(imageFingerprint('')).toBeNull();
    expect(imageFingerprint('https://cdn.example.com/')).toBeNull();
  });

  it('collects fingerprints from arrays and stored JSON alike', () => {
    const fromArray = imageFingerprints(['https://x/y/front_800x600.jpg']);
    const fromJson = imageFingerprints('["https://x/y/front.jpg"]');
    expect(fromArray).toEqual(fromJson);
    expect([...fromArray]).toEqual(['front.jpg']);
  });
});

describe('scoreAgainst', () => {
  it('treats an identical VIN as definite, whatever else differs', () => {
    const verdict = scoreAgainst(
      candidate({ vin: 'LGXCE6CB0P0123456', model: 'Something Else', modelYear: 2030 }),
      existing({ vin: 'lgxce6cb0p0123456' })
    );
    expect(verdict.confidence).toBe('definite');
    expect(verdict.reasons).toContain('vin-match');
  });

  it('treats make + model + year + variant as probable', () => {
    const verdict = scoreAgainst(candidate(), existing());
    expect(verdict.confidence).toBe('probable');
    expect(verdict.reasons).toContain('make-model-year-variant');
  });

  it('will not match a different make or a different model', () => {
    expect(scoreAgainst(candidate(), existing({ make: 'Tesla' })).confidence).toBe('none');
    expect(scoreAgainst(candidate(), existing({ model: 'Dolphin' })).confidence).toBe('none');
  });

  it('never matches when either side states no make', () => {
    expect(scoreAgainst(candidate({ make: null }), existing()).confidence).toBe('none');
    expect(scoreAgainst(candidate(), existing({ make: null })).confidence).toBe('none');
  });

  it('calls same make/model/year with a shared image a possible duplicate', () => {
    const verdict = scoreAgainst(
      candidate({ variant: 'Comfort', sourcePrice: null, images: ['https://cdn.example.com/photos/yuan-plus-front.jpg'] }),
      existing({ variant: null, images_json: '["https://cdn.example.com/photos/yuan-plus-front_640x480.jpg"]' })
    );
    expect(verdict.confidence).toBe('possible');
    expect(verdict.reasons).toContain('shared-image');
    expect(verdict.score).toBeGreaterThanOrEqual(0.6);
  });

  it('keeps a bare same-model-year match out of the review queue', () => {
    // No shared image, no price, no mileage, different trim: not worth a human's
    // time, so it must not be flagged.
    const verdict = scoreAgainst(
      candidate({ variant: 'Comfort', sourcePrice: 111111, images: [] }),
      existing({ variant: 'Deluxe', source_price: 999999, images_json: '["https://cdn.example.com/other.jpg"]' })
    );
    expect(verdict.confidence).toBe('none');
    expect(isFlagged({ ...verdict, matchedId: 1 })).toBe(false);
  });

  it('treats an unknown year as weak evidence rather than a match', () => {
    const verdict = scoreAgainst(
      candidate({ variant: null, modelYear: null, sourcePrice: null, images: [] }),
      existing({ variant: null, model_year: null })
    );
    expect(verdict.confidence).toBe('none');
    expect(verdict.reasons).toContain('make-model-year-unknown');
  });
});

describe('findDuplicate', () => {
  it('picks the strongest row and reports which one', () => {
    const verdict = findDuplicate(candidate(), [
      existing({ id: 1, model: 'Dolphin' }),
      existing({ id: 2 }),
      existing({ id: 3, vin: null }),
    ]);
    expect(verdict.matchedId).toBe(2);
    expect(verdict.confidence).toBe('probable');
  });

  it('returns a definite VIN match even when a weaker match scores higher', () => {
    const verdict = findDuplicate(candidate({ vin: 'LGXCE6CB0P0123456' }), [
      existing({ id: 5, make: 'NIO', model: 'ES6', variant: null }),
      existing({ id: 9, vin: 'LGXCE6CB0P0123456', model: 'Dolphin', model_year: 2019, variant: null }),
    ]);
    expect(verdict.confidence).toBe('definite');
    expect(verdict.matchedId).toBe(9);
  });

  it('breaks a tie by the lower id so the verdict is stable across runs', () => {
    const verdict = findDuplicate(candidate(), [existing({ id: 7 }), existing({ id: 3 })]);
    expect(verdict.matchedId).toBe(3);
  });

  it('returns no match against an empty catalogue', () => {
    const verdict = findDuplicate(candidate(), []);
    expect(verdict.confidence).toBe('none');
    expect(verdict.matchedId).toBeNull();
  });

  it('can exclude a row, which is how a re-crawl avoids matching itself', () => {
    const verdict = findDuplicate(candidate(), [existing({ id: 4 })], { excludeId: 4 });
    expect(verdict.matchedId).toBeNull();
  });
});

describe('isFlagged', () => {
  it('withholds a new record only for real evidence', () => {
    expect(isFlagged({ confidence: 'definite', score: 1, matchedId: 1, reasons: [] })).toBe(true);
    expect(isFlagged({ confidence: 'probable', score: 0.9, matchedId: 1, reasons: [] })).toBe(true);
    expect(isFlagged({ confidence: 'possible', score: 0.75, matchedId: 1, reasons: [] })).toBe(true);
    expect(isFlagged({ confidence: 'none', score: 0.5, matchedId: null, reasons: [] })).toBe(false);
  });
});
