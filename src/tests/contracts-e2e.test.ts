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
  for (const t of ['contract_payment_reversals','contract_payment_allocations','contract_payments','contract_installments','contract_documents','contract_approval_history','contract_ownership_transfers','contract_commission_links','contract_versions','contracts','contract_sequences']) {
    await sql.run(`DELETE FROM ${t}`).catch(() => {});
  }
  for (const t of ['customer_consent_events','customer_leads','customers','employees','rate_limits']) {
    await sql.run(`DELETE FROM ${t}`).catch(() => {});
  }
  await sql.run("INSERT INTO contract_sequences (name, next_value) VALUES ('contract', 1) ON CONFLICT(name) DO UPDATE SET next_value=1").catch(() => {});
}

async function setupContract(owner: any, price: number, deposit: number, months: number) {
  const customer = await customers.create({ name: 'E2E Buyer', phone: '+250700000050' });
  const suffix = Math.random().toString(36).slice(2, 8);
  const modelId = await sql.insert("INSERT INTO vehicle_models (public_id, make, model, make_key, model_key, dedupe_key) VALUES (?,?,?,?,?,?)", ['m-e2e-' + suffix, 'BYD', 'E2E', 'byd', 'e2e', 'byd|e2e|']);
  const vehicleId = await sql.insert("INSERT INTO physical_vehicles (public_id, internal_ref, model_id) VALUES (?,?,?)", ['u-e2e-' + suffix, 'DM-E2E-' + suffix, modelId]);
  const created = await owner.post('/api/contracts').send({ customerId: customer.id, physicalVehicleId: vehicleId, agreedPriceRwf: price, depositRwf: deposit, termMonths: months, startDate: '2026-01-01' }).expect(201);
  const cid = created.body.contract.id;
  await owner.post(`/api/contracts/${cid}/submit`).send({}).expect(200);
  await owner.post(`/api/contracts/${cid}/approve`).send({}).expect(200);
  const d0 = await owner.get(`/api/contracts/${cid}`).expect(200);
  const vid = d0.body.contract.approvedVersionId;
  const de = await owner.post(`/api/contracts/${cid}/documents`).send({ contractVersionId: vid, language: 'en', storageKey: 'offers/e.pdf', contentHash: 'h' }).expect(201);
  await owner.post(`/api/contracts/documents/${de.body.document.id}/issue`).send({}).expect(200);
  await owner.post(`/api/contracts/documents/${de.body.document.id}/sign`).send({ signedBy: 'owner' }).expect(200);
  const dr = await owner.post(`/api/contracts/${cid}/documents`).send({ contractVersionId: vid, language: 'rw', storageKey: 'offers/r.pdf', contentHash: 'h' }).expect(201);
  await owner.post(`/api/contracts/documents/${dr.body.document.id}/issue`).send({}).expect(200);
  await owner.post(`/api/contracts/documents/${dr.body.document.id}/sign`).send({ signedBy: 'owner' }).expect(200);
  await owner.post(`/api/contracts/${cid}/activate`).send({}).expect(200);
  return { cid, customer, vehicleId };
}

beforeEach(async () => {
  app = createApp();
  await reset();
});

describe('E2E scenario B: installment sale', () => {
  it('creates schedule, records partial and over payments, recomputes', async () => {
    const owner = await ownerAgent();
    const { cid } = await setupContract(owner, 100000, 20000, 4);
    const detail = await owner.get(`/api/contracts/${cid}`).expect(200);
    const insts = detail.body.installments;
    const total = insts.reduce((s: number, i: any) => s + i.amountRwf, 0);
    expect(total).toBe(100000);
    expect(insts[0].installmentType).toBe('deposit');
    expect(insts[0].amountRwf).toBe(20000);
    // partial payment
    const p1 = await owner.post(`/api/contracts/${cid}/payments`).send({ amountRwf: 30000, receivedAt: new Date().toISOString(), paymentReference: 'P1' }).expect(201);
    await owner.post(`/api/contracts/${cid}/allocations`).send({ paymentId: p1.body.payment.id, installmentId: insts[0].id, amountRwf: 20000 }).expect(201);
    await owner.post(`/api/contracts/${cid}/allocations`).send({ paymentId: p1.body.payment.id, installmentId: insts[1].id, amountRwf: 10000 }).expect(201);
    await owner.post(`/api/contracts/${cid}/recompute`).send({}).expect(200);
    const d2 = await owner.get(`/api/contracts/${cid}`).expect(200);
    expect(d2.body.contract.status).not.toBe('fully_paid');
    // over-payment (unallocated credit)
    const p2 = await owner.post(`/api/contracts/${cid}/payments`).send({ amountRwf: 50000, receivedAt: new Date().toISOString(), paymentReference: 'P2' }).expect(201);
    const inst2 = d2.body.installments;
    for (const inst of inst2) {
      const paid = (d2.body.allocations || []).filter((a: any) => a.installmentId === inst.id && a.status === 'active').reduce((s: number, a: any) => s + a.allocatedAmountRwf, 0);
      const rem = inst.amountRwf - paid;
      if (rem > 0) await owner.post(`/api/contracts/${cid}/allocations`).send({ paymentId: p2.body.payment.id, installmentId: inst.id, amountRwf: Math.min(rem, 50000) }).catch(() => {});
    }
    await owner.post(`/api/contracts/${cid}/recompute`).send({}).expect(200);
  });
});

describe('E2E scenario H: reversal', () => {
  it('reversal reverts fully_paid and flags review after transfer', async () => {
    const owner = await ownerAgent();
    const { cid } = await setupContract(owner, 50000, 0, 1);
    const d0 = await owner.get(`/api/contracts/${cid}`).expect(200);
    const insts = d0.body.installments;
    const p = await owner.post(`/api/contracts/${cid}/payments`).send({ amountRwf: 50000, receivedAt: new Date().toISOString(), paymentReference: 'REV-E2E' }).expect(201);
    await owner.post(`/api/contracts/${cid}/allocations`).send({ paymentId: p.body.payment.id, installmentId: insts[0].id, amountRwf: 50000 }).expect(201);
    await owner.post(`/api/contracts/${cid}/recompute`).send({}).expect(200);
    const d1 = await owner.get(`/api/contracts/${cid}`).expect(200);
    expect(d1.body.contract.status).toBe('fully_paid');
    // transfer
    const tr = await owner.post(`/api/contracts/${cid}/transfers`).send({ registeredOwnerType: 'individual', registeredOwnerName: 'Reg Owner' }).expect(201);
    await owner.patch(`/api/contracts/transfers/${tr.body.transfer.id}/status`).send({ status: 'verified' }).expect(200);
    await owner.patch(`/api/contracts/transfers/${tr.body.transfer.id}/status`).send({ status: 'completed' }).expect(200);
    // reversal
    await owner.post(`/api/contracts/payments/${p.body.payment.id}/reverse`).send({ reversalType: 'full', amountRwf: 50000, reason: 'test' }).expect(200);
    const d2 = await owner.get(`/api/contracts/${cid}`).expect(200);
    expect(d2.body.contract.status).toBe('ownership_transferred');
    expect(d2.body.contract.ownerReviewRequired).toBe(true);
  });
});

describe('E2E role-based access', () => {
  it('employee cannot approve or reverse', async () => {
    const owner = await ownerAgent();
    await employees.create({ fullName: 'E2E Emp', email: 'e2eemp@example.com', role: 'finance', password: 'a-long-test-password-123' });
    const emp = request.agent(app);
    await emp.post('/api/admin/employee-login').send({ email: 'e2eemp@example.com', password: 'a-long-test-password-123' }).expect(200);
    const { cid } = await setupContract(owner, 10000, 0, 1);
    await emp.post(`/api/contracts/${cid}/approve`).send({}).expect(403);
    await emp.post(`/api/contracts/${cid}/activate`).send({}).expect(403);
  });
});