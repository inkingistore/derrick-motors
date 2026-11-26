import { describe, it, expect } from 'vitest';
import { sql } from '../db/connection';
import { engineSql } from '../db/driver';
import { CONTRACT_DDL, CONTRACT_ADDITIONS, CONTRACT_TABLES } from '../db/contract-ddl';
import '../db/crm-schema';
import '../db/customer-schema';
import '../db/contract-schema';

async function tableNames(): Promise<string[]> {
  const rows = await sql.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
  return rows.map((r) => r.name);
}

describe('Contract schema exists', () => {
  it('creates every table the phase needs', async () => {
    const names = await tableNames();
    for (const t of CONTRACT_TABLES) {
      expect(names).toContain(t);
    }
  });

  it('leaves pre-existing tables untouched', async () => {
    const names = await tableNames();
    for (const t of ['cars', 'leads', 'customers', 'commission_cases', 'commission_receipts']) {
      expect(names).toContain(t);
    }
  });

  it('can be initialised twice without error', async () => {
    await expect(sql.exec(engineSql(sql.engine, CONTRACT_DDL))).resolves.toBeUndefined();
  });

  it('declares no down-migration and no rewrite of existing tables', () => {
    expect(CONTRACT_DDL).not.toMatch(/DROP\s+TABLE/i);
    expect(CONTRACT_DDL).not.toMatch(/ALTER\s+TABLE/i);
    for (const t of ['cars', 'leads', 'commission_cases', 'commission_receipts', 'customers']) {
      expect(CONTRACT_ADDITIONS.map(([x]) => x)).not.toContain(t);
    }
  });

  it('stays inside the verified translation subset', () => {
    const pg = engineSql('postgres', CONTRACT_DDL);
    expect(pg).not.toContain('INTEGER PRIMARY KEY AUTOINCREMENT');
    expect(pg).not.toContain("datetime('now')");
    expect(pg).toContain('SERIAL PRIMARY KEY');
    const forbidden = [/^\s*CHECK\s*\(/im, /\bCOLLATE\b/i, /\bGENERATED\s+ALWAYS\b/i, /\bCREATE\s+TRIGGER\b/i, /\bCREATE\s+VIEW\b/i];
    for (const f of forbidden) {
      expect(CONTRACT_DDL).not.toMatch(f);
    }
  });

  it('uses RESTRICT on all foreign keys (no CASCADE)', () => {
    expect(CONTRACT_DDL).not.toMatch(/ON DELETE CASCADE/i);
    expect(CONTRACT_DDL).not.toMatch(/ON DELETE SET NULL/i);
  });

  it('seeds the contract sequence', async () => {
    const row = await sql.get<{ next_value: number }>("SELECT next_value FROM contract_sequences WHERE name = 'contract'");
    expect(row).toBeDefined();
    expect(Number(row!.next_value)).toBeGreaterThanOrEqual(1);
  });
});
