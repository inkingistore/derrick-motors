import { sql } from './connection';
import { engineSql } from './driver';
import { WORK_DDL } from './work-ddl';
let registered = false;
export function ensureWorkSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(() => sql.exec(engineSql(sql.engine, WORK_DDL)));
}
