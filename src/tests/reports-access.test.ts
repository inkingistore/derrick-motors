import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { customers } from '../db/customers';
import { employees } from '../db/employees';
import { db } from '../db';

let app: ReturnType<typeof createApp>;

async function reset() {
  for (const table of ['customer_consent_events', 'customer_roles', 'customer_leads', 'customer_referrals', 'commission_payouts', 'commission_receipts', 'commission_cases', 'activity_events', 'customers', 'employees', 'rate_limits', 'leads', 'cars']) await sql.run(`DELETE FROM ${table}`).catch(() => {});
}

beforeEach(async () => { app = createApp(); await reset(); });

describe('aggregate reports access', () => {
  it('allows viewer employees to read aggregate reports without exposing customer or lead PII', async () => {
    const customer = await customers.create({ name: 'Private Customer Name', phone: '+250788123456', sourceType: 'direct' });
    await db.leads.add({ name: 'Private Lead Name', phone: '+250788654321', interest: 'BYD Atto 3', at: new Date().toISOString() });
    await sql.run("UPDATE customers SET status='active' WHERE id=?", [customer.id]);
    await db.cars.insert({ brand: 'BYD', category: 'SUV', price: 25000000, range: 400, status: 'published' } as any);

    await employees.create({ fullName: 'Read Only Viewer', email: 'viewer@example.com', role: 'viewer', password: 'a-long-test-password-123' });
    const viewer = request.agent(app);
    await viewer.post('/api/admin/employee-login').send({ email: 'viewer@example.com', password: 'a-long-test-password-123' }).expect(200);
    const response = await viewer.get('/api/reports').expect(200);
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain('Private Customer Name');
    expect(serialized).not.toContain('+250788123456');
    expect(serialized).not.toContain('Private Lead Name');
    expect(serialized).not.toContain('+250788654321');
    expect(response.body.customers).toEqual([{ status: 'active' }]);
    expect(response.body.leads).toEqual([expect.objectContaining({ interest: 'BYD Atto 3' })]);
    expect(response.body.cars).toEqual([expect.objectContaining({ brand: 'BYD', category: 'SUV', price: 25000000 })]);
  });

  it('does not grant aggregate reports to roles without reports.read', async () => {
    await employees.create({ fullName: 'Sales Agent', email: 'sales-report@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const sales = request.agent(app);
    await sales.post('/api/admin/employee-login').send({ email: 'sales-report@example.com', password: 'a-long-test-password-123' }).expect(200);
    await sales.get('/api/reports').expect(403);
  });
});
