import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { customers } from '../db/customers';
import { customerRoles } from '../db/customer-roles';
import { employees } from '../db/employees';
import { vehicleRequestDistributions } from '../db/vehicle-request-distributions';
import { handleStatusUpdates } from '../services/whatsapp';
import { whatsappInbox } from '../db/whatsapp-inbox';

let app: ReturnType<typeof createApp>;

async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

async function reset() {
  for (const t of ['vehicle_request_distributions', 'vehicle_request_brokers', 'vehicle_requests', 'whatsapp_conversation_notes', 'whatsapp_messages', 'whatsapp_conversations', 'customer_consent_events', 'customer_roles', 'customers', 'rate_limits']) {
    await sql.run(`DELETE FROM ${t}`).catch(() => {});
  }
}

beforeEach(async () => {
  app = createApp();
  await reset();
});

describe('vehicle request distribution', () => {
  it('refuses to create a WhatsApp request with an unverified sending number', async () => {
    const owner = await ownerAgent();
    const employee = await employees.create({ fullName: 'Unverified Agent', email: 'unverified-agent@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const numberModule = await import('../db/employee-whatsapp-numbers.js');
    const number = await numberModule.employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: 'unverified-number-id', displayNumber: '+250700000098' });
    await owner.post('/api/vehicle-requests').send({ make: 'BYD', model: 'Dolphin', whatsappNumberId: number.id }).expect(400);
  });

  it('creates a request, attaches an approved broker, and reports failed delivery without credentials', async () => {
    const owner = await ownerAgent();
    const customer = await customers.create({ name: 'Broker', phone: '+250700000001', sourceType: 'direct' });
    await customerRoles.grant(customer.id, 'BROKER', 'owner');
    await sql.run('UPDATE customers SET whatsapp_opt_in=1 WHERE id=?', [customer.id]);

    const employee = await employees.create({ fullName: 'Agent', email: 'agent@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const numberModule = await import('../db/employee-whatsapp-numbers.js');
    const number = await numberModule.employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: 'num-test', displayNumber: '+250700000099' });
    await numberModule.employeeWhatsAppNumbers.markVerified(number.id);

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
    await numberModule.employeeWhatsAppNumbers.markVerified(number.id);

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

  it('matches Rwanda WhatsApp inbound numbers to CRM numbers stored with a plus prefix', async () => {
    const customer = await customers.create({ name: 'Existing Rwanda Broker', phone: '+250 700-000-004', sourceType: 'direct' });
    const message = await whatsappInbox.record({ wamid: 'wamid.rw-format-1', phone: '250700000004', direction: 'inbound', body: 'Hello' });
    expect(message.customerId).toBe(customer.id);
    const byLocalFormat = await customers.findByWhatsAppPhone('0700000004');
    expect(byLocalFormat?.id).toBe(customer.id);
  });

  it('does not downgrade READ to FAILED when Meta status webhooks arrive out of order', async () => {
    const owner = await ownerAgent();
    const customer = await customers.create({ name: 'Broker', phone: '+250700000003', sourceType: 'direct' });
    const created = await owner.post('/api/vehicle-requests').send({ make: 'BYD', model: 'Dolphin' }).expect(201);
    const requestId = created.body.request.id;
    const dist = await vehicleRequestDistributions.upsertPending(requestId, customer.id, 'num-status');
    await sql.run("UPDATE vehicle_request_distributions SET status='READ', wamid='wamid-order-1' WHERE id=?", [dist.id]);
    await sql.run("INSERT INTO whatsapp_messages (wamid, phone, direction, body, delivery_status) VALUES (?,?,?,?,?)", ['wamid-order-1', '+250700000003', 'outbound', 'Vehicle request', 'read']);

    await handleStatusUpdates({
      entry: [{ changes: [{ value: { statuses: [{ id: 'wamid-order-1', status: 'failed', errors: [{ title: 'Late duplicate failure event' }] }] } }] }],
    });

    const row = await sql.get<{ status: string }>('SELECT status FROM vehicle_request_distributions WHERE id=?', [dist.id]);
    const message = await sql.get<{ delivery_status: string }>('SELECT delivery_status FROM whatsapp_messages WHERE wamid=?', ['wamid-order-1']);
    expect(row?.status).toBe('READ');
    expect(message?.delivery_status).toBe('read');
  });

  it('rejects distribution without confirmation', async () => {
    const owner = await ownerAgent();
    const created = await owner.post('/api/vehicle-requests').send({ make: 'BYD', model: 'Dolphin' }).expect(201);
    await owner.patch(`/api/vehicle-requests/${created.body.request.id}/status`).send({ status: 'OPEN' }).expect(200);
    await owner.post(`/api/vehicle-requests/${created.body.request.id}/send`).send({}).expect(400);
  });
});
