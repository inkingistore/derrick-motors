import { describe, it, expect } from 'vitest';
import {
  buildDedupeKey,
  buildGeoKey,
  haversineMeters,
  inferPowerType,
  isUsableStation,
  normalizeConnectorType,
  normalizeCoordinates,
  normalizeCurrency,
  normalizeNumber,
  normalizeStatus,
  normalizeText,
} from '../services/charging/normalize';

/**
 * Normalization is what makes several providers comparable, so these cases are
 * where "CCS" from one network must become "CCS2" for the whole site.
 */
describe('connector type normalization', () => {
  it('collapses CCS variants onto one canonical type', () => {
    for (const alias of ['CCS2', 'CCS 2', 'CCS', 'EV CCS', 'EVSE2', 'dc combo', 'combo']) {
      expect(normalizeConnectorType(alias)).toBe('CCS2');
    }
  });

  it('keeps CCS1 distinct from CCS2', () => {
    expect(normalizeConnectorType('CCS1')).toBe('CCS1');
    expect(normalizeConnectorType('CCS 1')).toBe('CCS1');
  });

  it('normalizes CHAdeMO regardless of casing', () => {
    expect(normalizeConnectorType('CHAdeMO')).toBe('CHADEMO');
    expect(normalizeConnectorType('chademo')).toBe('CHADEMO');
  });

  it('normalizes AC connectors and their brand names', () => {
    expect(normalizeConnectorType('Type 2')).toBe('TYPE2');
    expect(normalizeConnectorType('TYPE_2')).toBe('TYPE2');
    expect(normalizeConnectorType('Mennekes')).toBe('TYPE2');
    expect(normalizeConnectorType('J1772')).toBe('TYPE1');
  });

  it('distinguishes GB/T DC from GB/T AC', () => {
    expect(normalizeConnectorType('GB/T')).toBe('GB_T_DC');
    expect(normalizeConnectorType('GB/T DC')).toBe('GB_T_DC');
    expect(normalizeConnectorType('GB/T AC')).toBe('GB_T_AC');
  });

  it('falls back to UNKNOWN rather than guessing', () => {
    expect(normalizeConnectorType('Mystery Plug')).toBe('UNKNOWN');
    expect(normalizeConnectorType(null)).toBe('UNKNOWN');
    expect(normalizeConnectorType('')).toBe('UNKNOWN');
  });
});

describe('power type inference', () => {
  it('trusts an explicit provider value', () => {
    expect(inferPowerType('AC', 'UNKNOWN')).toBe('AC');
    expect(inferPowerType('dc', 'UNKNOWN')).toBe('DC');
  });

  it('derives DC from DC-capable connector standards', () => {
    expect(inferPowerType(undefined, 'CCS2')).toBe('DC');
    expect(inferPowerType(undefined, 'CHADEMO')).toBe('DC');
    expect(inferPowerType(undefined, 'GB_T_DC')).toBe('DC');
  });

  it('derives AC from AC-only connector standards', () => {
    expect(inferPowerType(undefined, 'TYPE2')).toBe('AC');
    expect(inferPowerType(undefined, 'TYPE1')).toBe('AC');
  });

  it('does not guess for ambiguous connectors', () => {
    expect(inferPowerType(undefined, 'UNKNOWN')).toBe('UNKNOWN');
    expect(inferPowerType(undefined, 'NACS')).toBe('UNKNOWN');
  });
});

describe('status normalization never invents availability', () => {
  it('reports statusKnown false when the provider said nothing', () => {
    expect(normalizeStatus(undefined)).toEqual({ status: 'UNKNOWN', statusKnown: false });
    expect(normalizeStatus('')).toEqual({ status: 'UNKNOWN', statusKnown: false });
    expect(normalizeStatus('   ')).toEqual({ status: 'UNKNOWN', statusKnown: false });
  });

  it('does not treat a literal UNKNOWN as real data', () => {
    expect(normalizeStatus('UNKNOWN')).toEqual({ status: 'UNKNOWN', statusKnown: false });
  });

  it('maps OCPI status values onto the published set', () => {
    expect(normalizeStatus('AVAILABLE')).toEqual({ status: 'AVAILABLE', statusKnown: true });
    expect(normalizeStatus('CHARGING')).toEqual({ status: 'CHARGING', statusKnown: true });
    expect(normalizeStatus('OUTOFORDER')).toEqual({ status: 'OUT_OF_ORDER', statusKnown: true });
    expect(normalizeStatus('INOPERATIVE')).toEqual({ status: 'OUT_OF_ORDER', statusKnown: true });
    expect(normalizeStatus('out_of_order')).toEqual({ status: 'OUT_OF_ORDER', statusKnown: true });
  });

  it('rejects unrecognised status words instead of assuming available', () => {
    expect(normalizeStatus('sorta working')).toEqual({ status: 'UNKNOWN', statusKnown: false });
  });
});

describe('coordinate validation', () => {
  it('accepts real Rwanda coordinates', () => {
    expect(normalizeCoordinates(-1.9441, 30.0619)).toEqual({
      latitude: -1.9441,
      longitude: 30.0619,
    });
  });

  it('accepts numeric strings from providers', () => {
    expect(normalizeCoordinates('-1.9441', '30.0619')).toEqual({
      latitude: -1.9441,
      longitude: 30.0619,
    });
  });

  it('rejects out-of-range values', () => {
    expect(normalizeCoordinates(91, 30)).toEqual({ latitude: null, longitude: null });
    expect(normalizeCoordinates(-1.9, 181)).toEqual({ latitude: null, longitude: null });
  });

  it('rejects the 0/0 placeholder', () => {
    expect(normalizeCoordinates(0, 0)).toEqual({ latitude: null, longitude: null });
  });

  it('rejects missing or non-numeric values', () => {
    expect(normalizeCoordinates(null, 30)).toEqual({ latitude: null, longitude: null });
    expect(normalizeCoordinates('north-ish', 30)).toEqual({ latitude: null, longitude: null });
  });
});

describe('dedupe helpers', () => {
  it('builds a stable fingerprint from name, operator and city', () => {
    const a = buildDedupeKey('Kigali Hub', 'Kabisa', 'Kigali');
    const b = buildDedupeKey('  kigali   hub ', 'KABISA', 'kigali');
    expect(a).toBe(b);
  });

  it('returns null when there is nothing to match on', () => {
    expect(buildDedupeKey(null, null, 'Kigali')).toBeNull();
  });

  it('buckets coordinates into ~110m cells', () => {
    expect(buildGeoKey(-1.9441, 30.0619)).toBe('-1.944,30.062');
    expect(buildGeoKey(null, 30)).toBeNull();
  });

  it('measures real distance between two points', () => {
    // Kigali city centre to Nyamirambo, a few km apart.
    const meters = haversineMeters(-1.9441, 30.0619, -1.9833, 30.0447);
    expect(meters).toBeGreaterThan(3000);
    expect(meters).toBeLessThan(6000);
    expect(haversineMeters(-1.9441, 30.0619, -1.9441, 30.0619)).toBeCloseTo(0, 5);
  });
});

describe('primitive normalizers', () => {
  it('trims and collapses whitespace, rejecting empties', () => {
    expect(normalizeText('  a   b ')).toBe('a b');
    expect(normalizeText('   ')).toBeNull();
    expect(normalizeText(42)).toBeNull();
  });

  it('parses numbers defensively', () => {
    expect(normalizeNumber('30')).toBe(30);
    expect(normalizeNumber('')).toBeNull();
    expect(normalizeNumber('abc')).toBeNull();
    expect(normalizeNumber(Number.NaN)).toBeNull();
    expect(normalizeNumber(Infinity)).toBeNull();
  });

  it('only accepts three-letter currency codes', () => {
    expect(normalizeCurrency('rwf')).toBe('RWF');
    expect(normalizeCurrency('Rwandan Franc')).toBeNull();
  });
});

describe('usability gate', () => {
  it('accepts a record with a provider id', () => {
    expect(isUsableStation({ externalId: 'abc', name: null, latitude: null, longitude: null })).toBe(true);
  });

  it('accepts a nameless record that has coordinates and a name', () => {
    expect(isUsableStation({ externalId: null, name: 'Somewhere', latitude: -1.9, longitude: 30 })).toBe(true);
  });

  it('rejects a record with no id and no location', () => {
    expect(isUsableStation({ externalId: null, name: null, latitude: null, longitude: null })).toBe(false);
  });
});
