import { describe, it, expect } from 'vitest';
import { createApp } from '../app';
import { sql } from '../db/connection';
// The repository is imported on purpose: it must be usable without the schema
// being registered, exactly as the CRM repositories are.
import { customers } from '../db/customers';

/**
 * The safety property that keeps Customer schema registration gated.
 *
 * `src/app.ts` does not import `customer-schema.ts`, so booting the application
 * must leave the customer tables absent. This suite pins that, and pins it the
 * same way `crm-boot-safety.test.ts` pins the CRM case.
 *
 * Deliberately does NOT import `../db/customer-schema`, unlike
 * `customer-repositories.test.ts`.
 */
describe('booting the app does not create the Customer schema', () => {
  it('has no customer tables after createApp()', async () => {
    createApp();

    const tables = await sql.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'"
    );
    const names = tables.map((t) => t.name);
    const customerTables = names.filter((n) => /^(customers|customer_leads)$/.test(n));

    expect(customerTables).toEqual([]);
  });

  it('never imports the customer schema from the application entrypoint', async () => {
    const { readFileSync } = await import('node:fs');
    const appSource = readFileSync('src/app.ts', 'utf8');

    expect(appSource).not.toMatch(/customer-schema/);
    expect(appSource).not.toMatch(/ensureCustomerSchema/);
  });

  it('exposes the repository without registering the schema as a side effect', async () => {
    // Importing `customers` above must not have queued the DDL. Re-asserting that
    // a query on the customer tables fails proves the schema is still absent.
    expect(typeof customers.create).toBe('function');
    await expect(customers.count()).rejects.toBeTruthy();
  });
});
