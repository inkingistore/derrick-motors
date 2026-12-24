import { sql } from './connection';
import { engineSql } from './driver';
import { AUTH_RECOVERY_DDL } from './auth-recovery-ddl';

let registered = false;
export function ensureAuthRecoverySchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    await sql.exec(engineSql(sql.engine, AUTH_RECOVERY_DDL));
  });
}
