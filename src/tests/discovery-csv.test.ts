import { describe, it, expect } from 'vitest';
import { EXPORT_COLUMNS, IMPORT_COLUMNS, csvCell, parseCsv, parseCsvRows, toCsv } from '../services/discovery/csv';

/**
 * The CSV path is where an administrator's own data enters the catalogue, so a
 * parser that mangles a quoted field or lets a spreadsheet evaluate a value is
 * a data-integrity bug, not a formatting one.
 */

describe('csvCell', () => {
  it('leaves a plain value alone', () => {
    expect(csvCell('BYD Yuan Plus')).toBe('BYD Yuan Plus');
    expect(csvCell(2023)).toBe('2023');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });

  it('quotes a value containing a comma, quote or newline', () => {
    expect(csvCell('Yuan Plus, Flagship')).toBe('"Yuan Plus, Flagship"');
    expect(csvCell('say "hello"')).toBe('"say ""hello"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
  });

  it('defuses a value a spreadsheet would otherwise evaluate as a formula', () => {
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('+33 123')).toBe("'+33 123");
    expect(csvCell('-5')).toBe("'-5");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
  });
});

describe('toCsv', () => {
  it('writes a header and one row per record, with CRLF endings', () => {
    const csv = toCsv([{ id: 1, make: 'BYD' }], ['id', 'make']);
    expect(csv).toBe('id,make\r\n1,BYD\r\n');
  });
});

describe('parseCsvRows', () => {
  it('keeps a quoted comma together', () => {
    expect(parseCsvRows('a,"b,c",d')).toEqual([['a', 'b,c', 'd']]);
  });

  it('reads an escaped quote as one quote', () => {
    expect(parseCsvRows('a,"say ""hi""",c')).toEqual([['a', 'say "hi"', 'c']]);
  });

  it('keeps a newline inside a quoted field', () => {
    expect(parseCsvRows('a,"line1\nline2",c')).toEqual([['a', 'line1\nline2', 'c']]);
  });

  it('accepts CRLF, LF and a lone CR as line endings', () => {
    expect(parseCsvRows('a,b\r\nc,d\n')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(parseCsvRows('a,b\rc,d')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });
});

describe('parseCsv', () => {
  it('keys every record by header and normalizes header spelling', () => {
    const { headers, records } = parseCsv('Make,Model Year,Battery Kwh\nBYD,2023,60.5', ['make', 'model_year', 'battery_kwh']);
    expect(headers).toEqual(['make', 'model_year', 'battery_kwh']);
    expect(records[0]).toEqual({ make: 'BYD', model_year: '2023', battery_kwh: '60.5' });
  });

  it('strips a UTF-8 BOM, which every exported spreadsheet carries', () => {
    const { headers } = parseCsv('\ufeffmake,model\nBYD,Dolphin');
    expect(headers[0]).toBe('make');
  });

  it('reports headers it does not recognize instead of guessing at them', () => {
    const { unknownHeaders } = parseCsv('make,model,mystery\nBYD,Dolphin,x', ['make', 'model']);
    expect(unknownHeaders).toEqual(['mystery']);
  });

  it('drops a trailing blank line but keeps rows with any content', () => {
    const { records } = parseCsv('make\nBYD\n\n', ['make']);
    expect(records).toHaveLength(1);
  });

  it('round-trips a formula-looking value without changing it', () => {
    const csv = toCsv([{ note: '=1+1' }], ['note']);
    const { records } = parseCsv(csv, ['note']);
    expect(records[0].note).toBe('=1+1');
  });
});

describe('column lists', () => {
  it('exports the three prices as three separate columns', () => {
    expect(EXPORT_COLUMNS).toContain('source_price');
    expect(EXPORT_COLUMNS).toContain('source_currency');
    expect(EXPORT_COLUMNS).toContain('retail_price_rwf');
    expect(EXPORT_COLUMNS).toContain('reference_price_min_rwf');
    expect(EXPORT_COLUMNS).toContain('reference_price_max_rwf');
  });

  it('lets an import set make, model and powertrain but not review status', () => {
    expect(IMPORT_COLUMNS).toContain('make');
    expect(IMPORT_COLUMNS).toContain('model');
    expect(IMPORT_COLUMNS).toContain('powertrain_type');
    // Review status must never be an importable column: the file cannot publish.
    expect(IMPORT_COLUMNS).not.toContain('review_status');
    expect(IMPORT_COLUMNS).not.toContain('published_car_id');
  });
});
