import { describe, it, expect } from 'vitest';
import { databaseTimestampMs, isWithinWindow } from '../lib/database-time';

describe('database timestamps are parsed as UTC across host timezones', () => {
  it('parses SQLite/PostgreSQL timezone-less timestamps as UTC', () => {
    expect(databaseTimestampMs('2026-11-12 00:00:00')).toBe(Date.parse('2026-11-12T00:00:00Z'));
  });

  it('preserves explicit ISO timezone offsets', () => {
    expect(databaseTimestampMs('2026-11-12T02:00:00+02:00')).toBe(Date.parse('2026-11-12T00:00:00Z'));
  });

  it('rejects future inbound timestamps and timestamps older than the service window', () => {
    const now = Date.parse('2026-11-12T00:00:00Z');
    expect(isWithinWindow('2026-11-12 00:00:01', 86400000, now)).toBe(false);
    expect(isWithinWindow('2026-11-10 23:59:59', 86400000, now)).toBe(false);
    expect(isWithinWindow('2026-11-11 23:00:00', 86400000, now)).toBe(true);
    expect(isWithinWindow('2026-11-11 00:00:00', 86400000, now)).toBe(false);
  });
});
