import { sql } from './connection';
import { engineSql } from './driver';
import { EMPLOYEE_DDL } from './employee-ddl';

let registered = false;
export function ensureEmployeeSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    await sql.exec(engineSql(sql.engine, EMPLOYEE_DDL));
    const alters = [
      "ALTER TABLE employees ADD COLUMN department TEXT",
      "ALTER TABLE employees ADD COLUMN position TEXT",
      "ALTER TABLE employees ADD COLUMN profile_image_path TEXT",
      "ALTER TABLE employees ADD COLUMN responsibilities TEXT",
      "ALTER TABLE employees ADD COLUMN suspended_at TEXT",
      "ALTER TABLE employees ADD COLUMN last_login_at TEXT",
    ];
    for (const stmt of alters) {
      try { await sql.exec(engineSql(sql.engine, stmt)); } catch { /* column may already exist */ }
    }
  });
}
