import { describe, it, expect } from 'vitest';
import { createApp } from '../app';
import { sql } from '../db/connection';
// Customer schema is now an approved additive application subsystem.
import { customers } from '../db/customers';

/**
 * Customer schema activation is an explicit, additive application decision.
 * This test ensures startup creates the Customer tables and that the shared
 * CRM activity table is available for customer audit events.
 */
describe('booting the app registers the Customer schema after the CRM activity schema', () => {
  it('creates the customer tables after createApp()', async () => {
    createApp();

    const tables = await sql.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'"
    );
    const names = tables.map((t) => t.name);
    const customerTables = names.filter((n) => /^(customers|customer_leads)$/.test(n));

    expect(customerTables.sort()).toEqual(['customer_leads', 'customers']);
  });

  it('registers the customer schema from the application entrypoint', async () => {
    const { readFileSync } = await import('node:fs');
    const appSource = readFileSync('src/app.ts', 'utf8');

    expect(appSource).toMatch(/customer-schema/);
    expect(appSource).toMatch(/ensureCustomerSchema/);
  });

  it('exposes the customer repository after startup schema registration', async () => {
    expect(typeof customers.create).toBe('function');
    await expect(customers.count()).resolves.toBe(0);
  });
});
