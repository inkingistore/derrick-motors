import { sql } from './connection';
import { engineSql } from './driver';
import { WORK_ADDITIONS, WORK_DDL } from './work-ddl';
let registered = false;
export function ensureWorkSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    const runDdl = () => sql.exec(engineSql(sql.engine, WORK_DDL));
    const applyAdditions = async () => {
      for (const [table, column, ddl] of WORK_ADDITIONS) {
        const columns = await sql.columns(table);
        if (!columns.includes(column)) {
          await sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
        }
      }
    };
    try {
      if (sql.engine === 'postgres') await sql.exec('SAVEPOINT work_ddl');
      await runDdl();
      if (sql.engine === 'postgres') await sql.exec('RELEASE SAVEPOINT work_ddl');
    } catch (err) {
      if (sql.engine === 'postgres') {
        try { await sql.exec('ROLLBACK TO SAVEPOINT work_ddl'); } catch { /* tx already unusable */ }
      }
      console.warn('[Work schema] initial DDL pass failed, applying column additions then retrying:', (err as Error).message);
    }
    await applyAdditions();
    await runDdl();
  });
}
