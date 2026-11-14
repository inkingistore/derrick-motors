import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { customers } from '../db/customers';
import { employees } from '../db/employees';
import { dealers } from '../db/dealers';

let app: ReturnType<typeof createApp>;

async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

async function reset() {
  for (const t of ['commission_payouts', 'commission_receipts', 'commission_cases', 'customer_referrals', 'showroom_partnerships', 'customer_consent_events', 'customer_roles', 'customer_leads', 'dealers', 'activity_events', 'customers', 'employees', 'rate_limits']) {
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

  it('calculates the standard 20% showroom share before the 10% referrer reward', async () => {
    const owner = await ownerAgent();
    const customer = await customers.create({ name: 'Referred Customer', phone: '+250700000003', sourceType: 'personal_referral', sourceName: 'Referral', referrerName: 'External Referrer', referrerPhone: '+250700000004' });
    const dealer = await dealers.create({ name: 'Partner Showroom', status: 'active' });
    await owner.patch(`/api/customers/${customer.id}/owner-approval`).send({ sourceDecision: 'approved' }).expect(200);
    const created = await owner.post('/api/finance/cases').send({
      customerId: customer.id,
      dealerId: dealer.id,
      vehicleDescription: 'BYD Atto 3',
      expectedCommissionRwf: 1000000,
    }).expect(201);
    const caseId = created.body.commissionCase.id;
    expect(created.body.commissionCase.partner_share_pct).toBe(20);
    await owner.patch(`/api/finance/cases/${caseId}/owner-approval`).send({
      compensationType: 'percentage_of_net',
      sharePct: 10,
      partnerSharePct: 20,
      agreementNote: 'Standard 10% of Derrick Motors net commission after showroom share',
    }).expect(200);
    await owner.post(`/api/finance/cases/${caseId}/receipts`).send({
      amountRwf: 1000000,
      receivedAt: new Date().toISOString(),
      paymentReference: 'POLICY-20-10',
    }).expect(201);
    const payouts = await sql.all<{ payout_type: string; amount_rwf: number }>('SELECT payout_type, amount_rwf FROM commission_payouts WHERE case_id=? ORDER BY payout_type', [caseId]);
    expect(payouts).toEqual(expect.arrayContaining([
      expect.objectContaining({ payout_type: 'showroom_partner', amount_rwf: 200000 }),
      expect.objectContaining({ payout_type: 'referrer_reward', amount_rwf: 80000 }),
    ]));
  });

  it('serializes concurrent receipts so they cannot exceed the expected commission', async () => {
    const owner = await ownerAgent();
    const customer = await customers.create({ name: 'Concurrent Customer', phone: '+250700000002', sourceType: 'personal_referral', sourceName: 'Test source' });
    await owner.patch(`/api/customers/${customer.id}/owner-approval`).send({ sourceDecision: 'approved' }).expect(200);
    const created = await owner.post('/api/finance/cases').send({
      customerId: customer.id,
      vehicleDescription: 'BYD Dolphin',
      expectedCommissionRwf: 1000000,
    }).expect(201);
    const caseId = created.body.commissionCase.id;
    await owner.patch(`/api/finance/cases/${caseId}/owner-approval`).send({
      compensationType: 'none', partnerSharePct: 20,
    }).expect(200);

    const postReceipt = (paymentReference: string) => owner.post(`/api/finance/cases/${caseId}/receipts`).send({
      amountRwf: 600000,
      receivedAt: new Date().toISOString(),
      paymentReference,
    });
    const responses = await Promise.all([postReceipt('CONCURRENT-1'), postReceipt('CONCURRENT-2')]);
    expect(responses.map((r) => r.status).sort()).toEqual([201, 400]);
    const total = await sql.get<{ total: number }>('SELECT COALESCE(SUM(amount_rwf),0) AS total FROM commission_receipts WHERE case_id=?', [caseId]);
    expect(Number(total?.total || 0)).toBeLessThanOrEqual(1000000);
  });
});
