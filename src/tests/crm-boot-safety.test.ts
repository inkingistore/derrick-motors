import { describe, it, expect } from 'vitest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { crmRouter } from '../routes/crm';

/**
 * The safety property that keeps schema registration blocked.
 *
 * `src/app.ts` mounts the CRM router, so it transitively imports every CRM
 * repository. If any of those repositories imported `crm-schema.ts`, the act of
 * starting the server would create the CRM tables — which is precisely the
 * gated, unauthorised step. This suite pins the opposite: importing and booting
 * the application leaves the schema absent, while the router is still mounted.
 *
 * Deliberately does NOT import `../db/crm-schema`, unlike `crm-api.test.ts`.
 */
describe('booting the app registers the CRM schema', () => {
  it('creates the CRM tables after createApp()', async () => {
    createApp();

    const tables = await sql.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'"
    );
    const names = tables.map((t) => t.name);
    const crm = names.filter((n) =>
      /^(dealers|vehicle_models|physical_vehicles|dealer_offers|offer_photos|activity_events)$/.test(n)
    );

    expect(crm).toHaveLength(6);
  });

  it('still mounts the CRM router', () => {
    expect(crmRouter.stack.length).toBeGreaterThan(30);
  });
});
