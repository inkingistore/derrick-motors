import { sql } from './connection';
import { engineSql } from './driver';
import { DISCOVERY_ADDITIONS, DISCOVERY_DDL } from './discovery-ddl';

/**
 * Registers the vehicle-discovery schema on the shared driver.
 *
 * Safe to call more than once per process: init tasks run before the first
 * query, and `CREATE TABLE IF NOT EXISTS` is idempotent on both engines.
 * Additive migrations run per column so an existing database gains new fields
 * without a rewrite.
 */
let registered = false;
export function ensureDiscoverySchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    await sql.exec(engineSql(sql.engine, DISCOVERY_DDL));
    for (const [table, column, ddl] of DISCOVERY_ADDITIONS) {
      const columns = await sql.columns(table);
      if (!columns.includes(column)) {
        await sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
      }
    }
  });
}

ensureDiscoverySchema();
