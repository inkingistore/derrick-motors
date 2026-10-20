import { sql } from './connection';
import { engineSql } from './driver';
import { CRM_ADDITIONS, CRM_DDL } from './crm-ddl';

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
    for (const [table, column, ddl] of CRM_ADDITIONS) {
      const columns = await sql.columns(table);
      if (!columns.includes(column)) {
        await sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
      }
    }
  });
}

ensureCrmSchema();
