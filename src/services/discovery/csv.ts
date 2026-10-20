/**
 * CSV for the discovery catalogue.
 *
 * Hand-written rather than pulled from a dependency, because the shape here is
 * small and the guidance to be careful is unusually strong: imported rows must
 * arrive as *drafts*, and a parser that silently mis-splits a quoted field
 * containing a comma would corrupt a model name or a price without anyone
 * noticing.
 *
 * The writer is RFC 4180 and the reader implements the parts of it that matter:
 * quoted fields, doubled quotes as an escape, embedded newlines, and CRLF or LF
 * line endings. Cells beginning with `=`, `+`, `-` or `@` are prefixed with a
 * single quote on export, which stops a spreadsheet from evaluating an imported
 * value as a formula.
 */

/** Columns the export always writes, in this order. */
export const EXPORT_COLUMNS = [
  'id',
  'make',
  'model',
  'variant',
  'model_year',
  'powertrain_type',
  'body_style',
  'transmission',
  'battery_capacity_kwh',
  'electric_range_km',
  'motor_power_kw',
  'mileage_km',
  'exterior_color',
  'source_price',
  'source_currency',
  'retail_price_rwf',
  'reference_price_min_rwf',
  'reference_price_max_rwf',
  'source_key',
  'source_url',
  'availability_status',
  'review_status',
  'verification_status',
  'data_completeness',
  'discovered_at',
] as const;

/** Columns an import may set. Anything else in the file is ignored. */
export const IMPORT_COLUMNS = [
  'make',
  'model',
  'variant',
  'model_year',
  'vin',
  'powertrain_type',
  'vehicle_condition',
  'body_style',
  'transmission',
  'battery_capacity_kwh',
  'electric_range_km',
  'motor_power_kw',
  'mileage_km',
  'exterior_color',
  'interior_color',
  'seat_count',
  'drivetrain',
  'source_price',
  'source_currency',
  'retail_price_rwf',
  'source_url',
  'source_key',
  'availability_status',
] as const;

/**
 * Quotes a cell only when it must be quoted, and neutralises spreadsheet
 * formula prefixes so an imported value can never be executed on open.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function toCsv(rows: Array<Record<string, unknown>>, columns: readonly string[] = EXPORT_COLUMNS): string {
  const header = columns.map(csvCell).join(',');
  const body = rows.map((row) => columns.map((column) => csvCell(row[column])).join(','));
  // CRLF and a trailing newline: what spreadsheet software expects.
  return [header, ...body].join('\r\n') + '\r\n';
}

/**
 * Parses CSV into rows of cells.
 *
 * State machine rather than a regex split, so a quoted field containing a comma,
 * a newline or an escaped `""` is preserved exactly as written.
 */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let i = 0;

  // A leading UTF-8 BOM is common in exported spreadsheets and is not data.
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  while (i < input.length) {
    const char = input[i];

    if (inQuotes) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      cell += char;
      i += 1;
      continue;
    }

    if (char === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (char === ',') {
      row.push(cell);
      cell = '';
      i += 1;
      continue;
    }
    if (char === '\r') {
      // Treat CRLF and a lone CR as one line break.
      if (input[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
      continue;
    }
    if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
      continue;
    }
    cell += char;
    i += 1;
  }

  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }

  // Drop a trailing empty line, which every writer produces.
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

export interface ParsedCsv {
  headers: string[];
  /** Each record keyed by header, with the formula-defusing quote removed. */
  records: Array<Record<string, string>>;
  /** Headers present in the file that no import column matches. */
  unknownHeaders: string[];
}

export function parseCsv(text: string, known: readonly string[] = IMPORT_COLUMNS): ParsedCsv {
  const rows = parseCsvRows(text);
  if (!rows.length) return { headers: [], records: [], unknownHeaders: [] };

  const headers = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const knownSet = new Set(known);
  const unknownHeaders = headers.filter((h) => h && !knownSet.has(h));

  const records: Array<Record<string, string>> = [];
  for (const cells of rows.slice(1)) {
    const record: Record<string, string> = {};
    headers.forEach((header, index) => {
      if (!header) return;
      let value = cells[index] ?? '';
      // Undo the export-time formula prefix so a round trip is lossless.
      if (value.startsWith("'") && /^'[=+\-@]/.test(value)) value = value.slice(1);
      record[header] = value.trim();
    });
    records.push(record);
  }

  return { headers, records, unknownHeaders };
}
