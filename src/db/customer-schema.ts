import { sql } from './connection';
import { engineSql } from './driver';
import { CUSTOMER_ADDITIONS, CUSTOMER_DDL } from './customer-ddl';

/**
 * Registers the Customer schema on the shared driver.
 *
 * Safe to call more than once per process: init tasks run before the first
 * query, and `CREATE TABLE IF NOT EXISTS` is idempotent on both engines.
 * Additive migrations run per column so an existing database gains new fields
 * without a rewrite.
 *
 * Purely additive: no existing table (`cars`, `leads`, `dealers`,
 * `vehicle_models`, `physical_vehicles`, `dealer_offers`, `offer_photos`,
 * `activity_events`, `discovery_*`, `charging_*`, `scrape_history`) is created,
 * altered or dropped here.
 *
 * **Deliberately NOT imported by `app.ts`.** Booting the application must not
 * create the customer tables — that is the same gated, unauthorised step the CRM
 * schema holds back (`crm-schema.ts`). This module is imported explicitly by the
 * isolated tests today; wiring it into startup is a separate, authorised change.
 *
 * **Dependency: the shared activity log.** A Customer change is appended to the
 * one `activity_events` table, which `CRM_DDL` owns — the Customer foundation
 * deliberately does not open a second log. So activating the Customer schema goes
 * together with the CRM schema; enabling it alone would leave `customers.create()`
 * writing to a table that does not exist. This is a documented coupling, not an
 * accident, and no DDL is duplicated here to hide it.
 */
let registered = false;
export function ensureCustomerSchema(): void {
  if (registered) return;
  registered = true;
  sql.addInit(async () => {
    await sql.exec(engineSql(sql.engine, CUSTOMER_DDL));
    for (const [table, column, ddl] of CUSTOMER_ADDITIONS) {
      const columns = await sql.columns(table);
      if (!columns.includes(column)) {
        await sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
      }
    }
  });
}

ensureCustomerSchema();
