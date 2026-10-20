import { describe, it, expect } from 'vitest';
import {
  classifyPowertrain,
  detectLanguage,
  parsePrice,
  parseMileage,
  parseBatteryKwh,
  parseRangeKm,
  parseMotorPower,
  splitTitle,
  normalizeMake,
  classifyAvailability,
} from '../services/discovery/normalize';

describe('powertrain classification', () => {
  it('sees a BEV from Chinese wording', () => {
    expect(classifyPowertrain('比亚迪元PLUS 纯电动 605公里')).toBe('BEV');
    expect(classifyPowertrain('2024 BYD Yuan Up pure electric 401km range')).toBe('BEV');
  });

  it('never calls a plug-in hybrid a BEV', () => {
    expect(classifyPowertrain('比亚迪宋PLUS 插电式混合动力')).toBe('PHEV');
    expect(classifyPowertrain('BYD Qin Plus PHEV plug-in hybrid')).toBe('PHEV');
  });

  it('classifies range-extended vehicles as PHEV, not BEV', () => {
    expect(classifyPowertrain('理想L7 增程式 电动')).toBe('PHEV');
    expect(classifyPowertrain('Li Auto range-extended electric SUV')).toBe('PHEV');
  });

  it('classifies conventional hybrids as HEV', () => {
    expect(classifyPowertrain('丰田凯美瑞 双擎 油电混合')).toBe('HEV');
    expect(classifyPowertrain('Toyota Corolla Hybrid non plug-in')).toBe('HEV');
  });

  it('classifies petrol and diesel as ICE', () => {
    expect(classifyPowertrain('大众朗逸 汽油版 1.5L')).toBe('ICE');
    expect(classifyPowertrain('2.0 diesel pickup')).toBe('ICE');
  });

  it('returns UNKNOWN instead of guessing from a brand name', () => {
    expect(classifyPowertrain('BYD Destroyer 05')).toBe('UNKNOWN');
    expect(classifyPowertrain('比亚迪 destroyer')).toBe('UNKNOWN');
    expect(classifyPowertrain('')).toBe('UNKNOWN');
    expect(classifyPowertrain(null, undefined)).toBe('UNKNOWN');
  });

  it('lets explicit non-electric wording beat a stray EV mention', () => {
    expect(classifyPowertrain('EV day promo — 1.5L petrol engine, 60L tank')).toBe('ICE');
    expect(classifyPowertrain('插电式混合动力 EV showroom')).toBe('PHEV');
  });
});

describe('language detection', () => {
  it('detects Chinese and English', () => {
    expect(detectLanguage('比亚迪元PLUS 纯电动 605公里')).toBe('zh');
    expect(detectLanguage('BYD Yuan Plus electric SUV for export')).toBe('en');
    expect(detectLanguage('BYD 元PLUS 纯电动 export zone')).toBe('mixed');
    expect(detectLanguage('')).toBe('unknown');
  });
});

describe('price parsing (three-price separation)', () => {
  it('expands Chinese 万 notation', () => {
    expect(parsePrice('¥13.98万')).toEqual({ value: 139800, currency: 'CNY' });
    expect(parsePrice('13.98万', '元')).toEqual({ value: 139800, currency: 'CNY' });
  });

  it('reads Rwandan and US prices', () => {
    expect(parsePrice('RWF 27,500,000')).toEqual({ value: 27500000, currency: 'RWF' });
    expect(parsePrice('$18,500')).toEqual({ value: 18500, currency: 'USD' });
  });

  it('returns null when no currency is stated (never assumes one)', () => {
    expect(parsePrice('139800')).toBeNull();
    expect(parsePrice('')).toBeNull();
    expect(parsePrice(null)).toBeNull();
  });

  it('rejects a raw unexpanded 万 shorthand', () => {
    // ¥13.98 without 万 would be 14 dollars for a car.
    expect(parsePrice('¥13.98')).toBeNull();
  });
});

describe('unit parsing', () => {
  it('reads mileage with and without 万公里', () => {
    expect(parseMileage('12,345 km')).toBe(12345);
    expect(parseMileage('1.2万公里')).toBe(12000);
    expect(parseMileage('15000')).toBe(15000);
    // A tiny bare number cannot be mileage.
    expect(parseMileage('12')).toBeNull();
    expect(parseMileage('')).toBeNull();
  });

  it('reads battery, range and power only when plausible', () => {
    expect(parseBatteryKwh('55.9 kWh')).toBe(55.9);
    expect(parseBatteryKwh('71.8度')).toBe(71.8);
    expect(parseBatteryKwh('2023')).toBeNull(); // a year is not a battery
    expect(parseRangeKm('CLTC 605km')).toBe(605);
    expect(parseRangeKm('续航 605 公里')).toBe(605);
    expect(parseRangeKm('80')).toBeNull(); // no unit, implausible as a range
    expect(parseMotorPower('150kW')).toBe(150);
    expect(parseMotorPower('201马力')).toBeCloseTo(149.9, 0);
    expect(parseMotorPower('')).toBeNull();
  });
});

describe('identity', () => {
  it('folds Chinese and English make names together', () => {
    expect(normalizeMake('比亚迪')).toBe('BYD');
    expect(normalizeMake('byd')).toBe('BYD');
    expect(normalizeMake('BYD Auto')).toBe('BYD');
    expect(normalizeMake('哪吒')).toBe('NETA');
    expect(normalizeMake('埃安')).toBe('AION');
  });

  it('splits a title into make, model and year', () => {
    expect(splitTitle('2024 BYD Yuan Up 401KM Flagship')).toMatchObject({ make: 'BYD', year: 2024 });
    expect(splitTitle('比亚迪元PLUS 2023款')).toMatchObject({ make: 'BYD', year: 2023 });
    expect(splitTitle('')).toEqual({ make: null, model: null, year: null });
  });
});

describe('availability (Phase 12)', () => {
  it('separates export listings from local stock', () => {
    expect(classifyAvailability('Export zone, worldwide shipping')).toBe('export_listing');
    expect(classifyAvailability('出口报关 汽车')).toBe('export_listing');
    expect(classifyAvailability('In stock in Kigali, physically available')).toBe('available_in_rwanda');
    expect(classifyAvailability('')).toBe('availability_unknown');
    expect(classifyAvailability('A great car')).toBe('availability_unknown');
  });

  it('does not call a Kigali SEO mention local availability', () => {
    expect(classifyAvailability('Best prices in Kigali — ships from Shanghai')).not.toBe(
      'available_in_rwanda'
    );
  });
});
