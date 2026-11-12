import { sql } from './connection';
import { engineSql } from './driver';
import { BROKER_APPLICATION_DDL } from './broker-application-ddl';

let registered = false;
export function ensureBrokerApplicationSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    await sql.exec(engineSql(sql.engine, BROKER_APPLICATION_DDL));
  });
}
