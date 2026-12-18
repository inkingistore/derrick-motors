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
 * **Activated by `app.ts`.** `ensureCrmSchema()` queues this schema first
 * because the partnership/finance tables declare PostgreSQL foreign keys to
 * `customers(id)`; `app.ts` also calls it explicitly before the remaining
 * `ensure*Schema()` functions. Booting a fresh PostgreSQL database must create
 * customers before those foreign-key targets (finding F1). This is the
 * authorised startup path; the isolated tests call the same function.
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
    // DDL first for a fresh database. On a legacy database the new indexes in
    // CUSTOMER_DDL reference columns that only exist as additions, so the first
    // pass can fail. PostgreSQL wraps that pass in a savepoint (a failed DDL
    // statement otherwise aborts the whole init transaction); SQLite applies
    // the additions and reruns the idempotent DDL to create the indexes.
    const runDdl = () => sql.exec(engineSql(sql.engine, CUSTOMER_DDL));
    const applyAdditions = async () => {
      for (const [table, column, ddl] of CUSTOMER_ADDITIONS) {
        const columns = await sql.columns(table);
        if (!columns.includes(column)) {
          await sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
        }
      }
    };

    try {
      if (sql.engine === 'postgres') await sql.exec('SAVEPOINT customer_ddl');
      await runDdl();
      if (sql.engine === 'postgres') await sql.exec('RELEASE SAVEPOINT customer_ddl');
    } catch (err) {
      if (sql.engine === 'postgres') {
        try { await sql.exec('ROLLBACK TO SAVEPOINT customer_ddl'); } catch { /* tx already unusable */ }
      }
      console.warn('[Customer schema] initial DDL pass failed, applying column additions then retrying:', (err as Error).message);
    }
    await applyAdditions();
    await runDdl();
  });
}

