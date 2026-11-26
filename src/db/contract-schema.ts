import { sql } from './connection';
import { engineSql } from './driver';
import { CONTRACT_ADDITIONS, CONTRACT_DDL } from './contract-ddl';

let registered = false;
export function ensureContractSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    // Migrate from the earlier full-unique index to the approved partial-unique index.
    await sql.exec('DROP INDEX IF EXISTS ux_cpa_pair');
    await sql.exec(engineSql(sql.engine, CONTRACT_DDL));
    for (const [table, column, ddl] of CONTRACT_ADDITIONS) {
      const columns = await sql.columns(table);
      if (!columns.includes(column)) {
        await sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
      }
    }
  });
}
ensureContractSchema();
