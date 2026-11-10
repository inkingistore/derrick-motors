import { sql } from './connection';
import { engineSql } from './driver';
import { EMPLOYEE_DDL } from './employee-ddl';

let registered = false;
export function ensureEmployeeSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    await sql.exec(engineSql(sql.engine, EMPLOYEE_DDL));
  });
}
