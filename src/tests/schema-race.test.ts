import { describe, it, expect } from 'vitest';
import { isBenignSchemaError } from '../db/base';

describe('cold-start DDL race classification (B7)', () => {
  it('tolerates known concurrent-DDL conflict codes', () => {
    for (const code of ['42P07', '42701', '42P06', '42710']) {
      expect(isBenignSchemaError({ code, message: 'duplicate' })).toBe(true);
    }
  });

  it('tolerates SQLite-style already-exists messages', () => {
    expect(isBenignSchemaError({ message: 'table foo already exists' })).toBe(true);
    expect(isBenignSchemaError({ message: 'duplicate column name: bar' })).toBe(true);
    expect(isBenignSchemaError({ message: 'duplicate object' })).toBe(true);
  });

  it('does not tolerate unique violations or invalid table definitions', () => {
    expect(isBenignSchemaError({ code: '23505', message: 'duplicate key violates unique constraint' })).toBe(false);
    expect(isBenignSchemaError({ code: '42P16', message: 'invalid table definition' })).toBe(false);
  });

  it('does not tolerate permission, syntax, or connection errors', () => {
    expect(isBenignSchemaError({ code: '42501', message: 'permission denied for table foo' })).toBe(false);
    expect(isBenignSchemaError({ code: '42601', message: 'syntax error at or near "CREAT"' })).toBe(false);
    expect(isBenignSchemaError({ code: '08006', message: 'connection failure' })).toBe(false);
    expect(isBenignSchemaError({ code: '23503', message: 'insert or update violates foreign key constraint' })).toBe(false);
    expect(isBenignSchemaError({ message: 'something completely unexpected' })).toBe(false);
    expect(isBenignSchemaError(null)).toBe(false);
  });
});
