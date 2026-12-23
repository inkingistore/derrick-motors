import { sql } from './connection';
import { engineSql } from './driver';
import { AUTH_SESSION_DDL } from './auth-session-ddl';

let registered = false;
export function ensureAuthSessionSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    await sql.exec(engineSql(sql.engine, AUTH_SESSION_DDL));
  });
}
