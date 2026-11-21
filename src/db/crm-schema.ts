import { sql } from './connection';
import { engineSql } from './driver';
import { CRM_ADDITIONS, CRM_DDL } from './crm-ddl';
import { PARTNERSHIP_DDL } from './partnership-ddl';
import { FINANCE_DDL, LOAN_DDL } from './finance-ddl';
import { ensureCustomerSchema } from './customer-schema';

/**
 * Registers the internal dealer/offer schema on the shared driver.
 *
 * Safe to call more than once per process: init tasks run before the first
 * query, and `CREATE TABLE IF NOT EXISTS` is idempotent on both engines.
 * Additive migrations run per column so an existing database gains new fields
 * without a rewrite.
 *
 * Purely additive: no existing table (`cars`, `leads`, `discovery_*`,
 * `charging_*`, `scrape_history`) is created, altered or dropped here.
 */
let registered = false;
export function ensureCrmSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    await sql.exec(engineSql(sql.engine, CRM_DDL));
    await sql.exec(engineSql(sql.engine, PARTNERSHIP_DDL));
    await sql.exec(engineSql(sql.engine, FINANCE_DDL));
    await sql.exec(engineSql(sql.engine, LOAN_DDL));
    const ownerApprovalAdditions: Array<[string, string, string]> = [
      ['customer_referrals', 'owner_approved_by', 'TEXT'],
      ['customer_referrals', 'owner_approved_at', 'TEXT'],
      ['commission_cases', 'referrer_compensation_type', "TEXT NOT NULL DEFAULT 'none'"],
      ['commission_cases', 'referrer_share_pct', 'INTEGER'],
      ['commission_cases', 'referrer_fixed_rwf', 'INTEGER'],
      ['commission_cases', 'referrer_agreement_note', 'TEXT'],
      ['commission_cases', 'owner_approved_by', 'TEXT'],
      ['commission_cases', 'owner_approved_at', 'TEXT'],
      ['commission_cases', 'loan_id', 'INTEGER'],
    ];
    for (const [table, column, ddl] of [...CRM_ADDITIONS, ...ownerApprovalAdditions]) {
      const columns = await sql.columns(table);
      if (!columns.includes(column)) {
        await sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
      }
    }
  });
}

/**
 * `PARTNERSHIP_DDL` and `FINANCE_DDL` reference `customers(id)`, and PostgreSQL
 * validates a foreign-key target when the table is created (SQLite does not).
 * Queue the customer schema first so a fresh PostgreSQL database boots; on an
 * existing database and on SQLite this is a no-op.
 */
ensureCustomerSchema();
ensureCrmSchema();
