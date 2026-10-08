import { sql } from './connection';
import { engineSql } from './driver';
import { CHARGING_ADDITIONS, CHARGING_DDL } from './charging-ddl';

/**
 * Registers the charging schema on the shared driver.
 *
 * Safe to call more than once per process: init tasks run before the first
 * query, and `CREATE TABLE IF NOT EXISTS` is idempotent on both engines.
 */
let registered = false;
export function ensureChargingSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    await sql.exec(engineSql(sql.engine, CHARGING_DDL));
    for (const [table, column, ddl] of CHARGING_ADDITIONS) {
      const columns = await sql.columns(table);
      if (!columns.includes(column)) {
        await sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
      }
    }
  });
}

ensureChargingSchema();