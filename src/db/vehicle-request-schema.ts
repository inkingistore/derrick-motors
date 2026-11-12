import { sql } from './connection';
import { engineSql } from './driver';
import { VEHICLE_REQUEST_DDL } from './vehicle-request-ddl';

export const VEHICLE_REQUEST_ADDITIONS: Array<[string, string, string]> = [
  ['vehicle_request_distributions', 'skip_reason', 'TEXT'],
  ['vehicle_request_distributions', 'retry_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['vehicle_request_distributions', 'next_retry_at', 'TEXT'],
  ['vehicle_request_distributions', 'claimed_by', 'TEXT'],
  ['vehicle_request_distributions', 'claimed_at', 'TEXT'],
  ['vehicle_request_distributions', 'lease_expires_at', 'TEXT'],
  ['vehicle_requests', 'whatsapp_template_parameters', 'TEXT'],
];

let registered = false;
export function ensureVehicleRequestSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    await sql.exec(engineSql(sql.engine, VEHICLE_REQUEST_DDL));
    for (const [table, column, ddl] of VEHICLE_REQUEST_ADDITIONS) {
      const columns = await sql.columns(table);
      if (!columns.includes(column)) await sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    }
  });
}
