import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { customers } from '../db/customers';
import { employees } from '../db/employees';

let app: ReturnType<typeof createApp>;

async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

async function reset() {
  for (const t of ['commission_payouts', 'commission_receipts', 'commission_cases', 'activity_events', 'customers', 'employees', 'rate_limits']) {
    await sql.run(`DELETE FROM ${t}`).catch(() => {});
  }
}

beforeEach(async () => {
  app = createApp();
  await reset();
});

describe('security and financial integrity', () => {
  it('rejects unauthenticated finance access', async () => {
    const res = await request(app).get('/api/finance/summary');
    expect(res.status).toBe(401);
  });

  it('rejects unauthenticated customer access', async () => {
    const res = await request(app).get('/api/customers');
    expect(res.status).toBe(401);
  });

  it('allows owner finance access and blocks sales employee finance access', async () => {
    await employees.create({ fullName: 'Sales Agent', email: 'sales@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const employee = request.agent(app);
    await employee.post('/api/admin/employee-login').send({ email: 'sales@example.com', password: 'a-long-test-password-123' }).expect(200);
    await employee.get('/api/finance/summary').expect(403);

    const owner = await ownerAgent();
    await owner.get('/api/finance/summary').expect(200);
  });

  it('prevents duplicate and over-limit commission receipts', async () => {
    const owner = await ownerAgent();
    const customer = await customers.create({ name: 'Test Customer', phone: '+250700000000', sourceType: 'personal_referral', sourceName: 'Test source', referrerName: 'Referrer', referrerPhone: '+250700000001' });
    await owner.patch(`/api/customers/${customer.id}/owner-approval`).send({ sourceDecision: 'approved' }).expect(200);

    const created = await owner.post('/api/finance/cases').send({
      customerId: customer.id,
      vehicleDescription: 'BYD Atto 3',
      salePriceRwf: 1000000,
      expectedCommissionRwf: 1000000,
    }).expect(201);
    const caseId = created.body.commissionCase.id;

    await owner.patch(`/api/finance/cases/${caseId}/owner-approval`).send({
      compensationType: 'none',
      partnerSharePct: 20,
      agreementNote: 'No referrer share',
    }).expect(200);

    const first = await owner.post(`/api/finance/cases/${caseId}/receipts`).send({
      amountRwf: 600000,
      receivedAt: new Date().toISOString(),
      paymentReference: 'REF-1',
    }).expect(201);
    expect(first.body.receipt.amount_rwf).toBe(600000);

    await owner.post(`/api/finance/cases/${caseId}/receipts`).send({
      amountRwf: 100000,
      receivedAt: new Date().toISOString(),
      paymentReference: 'REF-1',
    }).expect(400);

    await owner.post(`/api/finance/cases/${caseId}/receipts`).send({
      amountRwf: 500000,
      receivedAt: new Date().toISOString(),
      paymentReference: 'REF-2',
    }).expect(400);
  });
});
