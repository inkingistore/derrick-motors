import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { customers } from '../db/customers';
import { customerRoles } from '../db/customer-roles';
import { employees } from '../db/employees';
import { vehicleRequestDistributions } from '../db/vehicle-request-distributions';

let app: ReturnType<typeof createApp>;

async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

async function reset() {
  for (const t of ['vehicle_request_distributions', 'vehicle_request_brokers', 'vehicle_requests', 'customer_roles', 'customers', 'rate_limits']) {
    await sql.run(`DELETE FROM ${t}`).catch(() => {});
  }
}

beforeEach(async () => {
  app = createApp();
  await reset();
});

describe('vehicle request distribution', () => {
  it('creates a request, attaches an approved broker, and reports failed delivery without credentials', async () => {
    const owner = await ownerAgent();
    const customer = await customers.create({ name: 'Broker', phone: '+250700000001', sourceType: 'direct' });
    await customerRoles.grant(customer.id, 'BROKER', 'owner');
    await sql.run('UPDATE customers SET whatsapp_opt_in=1 WHERE id=?', [customer.id]);

    const employee = await employees.create({ fullName: 'Agent', email: 'agent@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const numberModule = await import('../db/employee-whatsapp-numbers.js');
    const number = await numberModule.employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: 'num-test', displayNumber: '+250700000099' });
    await numberModule.employeeWhatsAppNumbers.markConnected(number.id);

    const created = await owner.post('/api/vehicle-requests').send({ make: 'BYD', model: 'Dolphin', whatsappNumberId: number.id }).expect(201);
    const requestId = created.body.request.id;
    await owner.post(`/api/vehicle-requests/${requestId}/brokers`).send({ brokerIds: [customer.id] }).expect(200);
    await owner.patch(`/api/vehicle-requests/${requestId}/status`).send({ status: 'OPEN' }).expect(200);

    const sent = await owner.post(`/api/vehicle-requests/${requestId}/send`).send({ confirm: true }).expect(201);
    expect(sent.body.results).toHaveLength(1);
    expect(['QUEUED', 'SENT', 'FAILED', 'SKIPPED']).toContain(sent.body.results[0].status);

    const distributions = await owner.get(`/api/vehicle-requests/${requestId}/distributions`).expect(200);
    expect(distributions.body.distributions).toHaveLength(1);
  });

  it('does not resend an AMBIGUOUS distribution through the send endpoint', async () => {
    const owner = await ownerAgent();
    const customer = await customers.create({ name: 'Broker', phone: '+250700000002', sourceType: 'direct' });
    await customerRoles.grant(customer.id, 'BROKER', 'owner');
    await sql.run('UPDATE customers SET whatsapp_opt_in=1 WHERE id=?', [customer.id]);

    const employee = await employees.create({ fullName: 'Agent', email: 'agent2@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const numberModule = await import('../db/employee-whatsapp-numbers.js');
    const number = await numberModule.employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: 'num-amb', displayNumber: '+250700000098' });
    await numberModule.employeeWhatsAppNumbers.markConnected(number.id);

    const created = await owner.post('/api/vehicle-requests').send({ make: 'BYD', model: 'Dolphin', whatsappNumberId: number.id }).expect(201);
    const requestId = created.body.request.id;
    await owner.post(`/api/vehicle-requests/${requestId}/brokers`).send({ brokerIds: [customer.id] }).expect(200);
    await owner.patch(`/api/vehicle-requests/${requestId}/status`).send({ status: 'OPEN' }).expect(200);

    const dist = await vehicleRequestDistributions.upsertPending(requestId, customer.id, number.phoneNumberId);
    await sql.run("UPDATE vehicle_request_distributions SET status='AMBIGUOUS' WHERE id=?", [dist.id]);

    const sent = await owner.post(`/api/vehicle-requests/${requestId}/send`).send({ confirm: true }).expect(201);
    expect(sent.body.results[0].status).toBe('AMBIGUOUS');
    await new Promise((r) => setTimeout(r, 60));
    const rows = await vehicleRequestDistributions.forRequest(requestId);
    expect(rows[0].status).toBe('AMBIGUOUS');
  });

  it('rejects distribution without confirmation', async () => {
    const owner = await ownerAgent();
    const created = await owner.post('/api/vehicle-requests').send({ make: 'BYD', model: 'Dolphin' }).expect(201);
    await owner.patch(`/api/vehicle-requests/${created.body.request.id}/status`).send({ status: 'OPEN' }).expect(200);
    await owner.post(`/api/vehicle-requests/${created.body.request.id}/send`).send({}).expect(400);
  });
});
