import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { employees } from '../db/employees';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';
import { customers } from '../db/customers';
import { customerRoles } from '../db/customer-roles';
import { customerConsentEvents } from '../db/customer-consent-events';
import { brokerApplications } from '../db/broker-applications';

let app: ReturnType<typeof createApp>;

async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

async function reset() {
  for (const t of [
    'whatsapp_conversation_notes',
    'whatsapp_conversations',
    'whatsapp_messages',
    'employee_whatsapp_numbers',
    'customer_roles',
    'broker_applications',
    'customers',
    'customer_leads',
    'employees',
    'rate_limits',
  ]) {
    await sql.run(`DELETE FROM ${t}`).catch(() => {});
  }
}

beforeEach(async () => {
  app = createApp();
  await reset();
});

describe('broker registration verification', () => {
  it('creates one pending application from a WhatsApp registration keyword', async () => {
    const emp = await employees.create({ fullName: 'Owner Sales', email: 'owner-sales@example.com', role: 'sales', password: 'a-long-test-password-123' });
    await employeeWhatsAppNumbers.create({ employeeId: emp.id, phoneNumberId: '100000000001', displayNumber: '+250788000001' });
    const payload = { entry: [{ changes: [{ value: { metadata: { phone_number_id: '100000000001' }, messages: [{ id: 'reg-1', type: 'text', from: '250700000001', text: { body: 'REGISTER AS NEW BROKER' } }] } }] }] };
    await request(app).post('/api/whatsapp/webhook').send(payload).expect(200);
    await request(app).post('/api/whatsapp/webhook').send(payload).expect(200);

    const owner = await ownerAgent();
    const list = await owner.get('/api/whatsapp/broker-applications').expect(200);
    expect(list.body.applications).toHaveLength(1);
    expect(list.body.applications[0].status).toBe('PENDING_APPROVAL');
    expect(list.body.applications[0].phone).toBe('250700000001');
  });

  it('does not create a duplicate application for an existing pending applicant', async () => {
    const emp = await employees.create({ fullName: 'Owner Sales 2', email: 'owner-sales2@example.com', role: 'sales', password: 'a-long-test-password-123' });
    await employeeWhatsAppNumbers.create({ employeeId: emp.id, phoneNumberId: '100000000001', displayNumber: '+250788000001' });
    await request(app).post('/api/whatsapp/webhook').send({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: '100000000001' }, messages: [{ id: 'reg-2', type: 'text', from: '250700000002', text: { body: 'REGISTER AS NEW BROKER' } }] } }] }],
    }).expect(200);
    await request(app).post('/api/whatsapp/webhook').send({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: '100000000001' }, messages: [{ id: 'reg-3', type: 'text', from: '250700000002', text: { body: 'REGISTER AS NEW BROKER' } }] } }] }],
    }).expect(200);

    const owner = await ownerAgent();
    const list = await owner.get('/api/whatsapp/broker-applications').expect(200);
    expect(list.body.applications).toHaveLength(1);
  });

  it('reuses an existing customer identity and grants BROKER role on approval', async () => {
    const customer = await customers.create({ name: 'Existing Customer', phone: '+250700000003', sourceType: 'direct' });
    const application = await brokerApplications.create({ phone: '250700000003', customerId: customer.id });
    expect(application.customerId).toBe(customer.id);

    const owner = await ownerAgent();
    await owner.patch(`/api/whatsapp/broker-applications/${application.id}`).send({ action: 'approve' }).expect(200);
    const roles = await customerRoles.listForCustomer(customer.id);
    expect(roles.some((r: any) => r.role === 'BROKER')).toBe(true);
    expect(roles.some((r: any) => r.role === 'CUSTOMER')).toBe(false); // no implicit customer role stored; identity reused
  });

  it('rejects an application and requires a reason', async () => {
    const application = await brokerApplications.create({ phone: '250700000004' });
    const owner = await ownerAgent();
    await owner.patch(`/api/whatsapp/broker-applications/${application.id}`).send({ action: 'reject' }).expect(400);
    const rejected = await owner.patch(`/api/whatsapp/broker-applications/${application.id}`).send({ action: 'reject', reason: 'Incomplete information' }).expect(200);
    expect(rejected.body.application.status).toBe('REJECTED');
  });

  it('blocks employees from reviewing broker applications', async () => {
    await employees.create({ fullName: 'Agent', email: 'agent@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const agent = request.agent(app);
    await agent.post('/api/admin/employee-login').send({ email: 'agent@example.com', password: 'a-long-test-password-123' }).expect(200);
    await agent.get('/api/whatsapp/broker-applications').expect(403);
  });

  it('allows both registered WhatsApp numbers to initiate registration', async () => {
    const empA = await employees.create({ fullName: 'Agent A', email: 'a@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const empB = await employees.create({ fullName: 'Agent B', email: 'b@example.com', role: 'sales', password: 'a-long-test-password-123' });
    await employeeWhatsAppNumbers.create({ employeeId: empA.id, phoneNumberId: '100000000002', displayNumber: '+250700000005' });
    await employeeWhatsAppNumbers.create({ employeeId: empB.id, phoneNumberId: '100000000003', displayNumber: '+250700000006' });

    await request(app).post('/api/whatsapp/webhook').send({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: '100000000002' }, messages: [{ id: 'reg-a', type: 'text', from: '250700000005', text: { body: 'REGISTER AS NEW BROKER' } }] } }] }],
    }).expect(200);

    await request(app).post('/api/whatsapp/webhook').send({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: '100000000003' }, messages: [{ id: 'reg-b', type: 'text', from: '250700000006', text: { body: 'REGISTER AS NEW BROKER' } }] } }] }],
    }).expect(200);

    const owner = await ownerAgent();
    const list = await owner.get('/api/whatsapp/broker-applications').expect(200);
    expect(list.body.applications.length).toBeGreaterThanOrEqual(2);
  });
});


describe('WhatsApp consent (B3)', () => {
  it('opts a customer out on inbound STOP and records the event', async () => {
    const emp = await employees.create({ fullName: 'Consent Seller', email: 'consent@example.com', role: 'sales', password: 'a-long-test-password-123' });
    await employeeWhatsAppNumbers.create({ employeeId: emp.id, phoneNumberId: '100000000010', displayNumber: '+250788000010' });
    const customer = await customers.create({ name: 'Broker', phone: '250700000001', sourceType: 'direct' });
    await customers.setWhatsAppOptIn(customer.id, 'test', 'test');

    await request(app).post('/api/whatsapp/webhook').send({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: '100000000010' }, messages: [{ id: 'wamid.stop-1', type: 'text', from: '250700000001', text: { body: 'STOP' } }] } }] }],
    }).expect(200);

    // allow async processing
    await new Promise((r) => setTimeout(r, 50));
    const row = await sql.get<{ whatsapp_opt_in: number; whatsapp_opt_out_at: string | null }>('SELECT whatsapp_opt_in, whatsapp_opt_out_at FROM customers WHERE id=?', [customer.id]);
    expect(row?.whatsapp_opt_in).toBe(0);
    expect(row?.whatsapp_opt_out_at).toBeTruthy();
    const events = await customerConsentEvents.listForCustomer(customer.id);
    expect(events.some((e) => e.action === 'opt_out')).toBe(true);
  });

  it('re-consents explicitly on inbound START', async () => {
    const emp = await employees.create({ fullName: 'Consent Seller 2', email: 'consent2@example.com', role: 'sales', password: 'a-long-test-password-123' });
    await employeeWhatsAppNumbers.create({ employeeId: emp.id, phoneNumberId: '100000000011', displayNumber: '+250788000011' });
    const customer = await customers.create({ name: 'Broker', phone: '250700000002', sourceType: 'direct' });
    await customers.setWhatsAppOptOut(customer.id, 'test', 'test');

    await request(app).post('/api/whatsapp/webhook').send({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: '100000000011' }, messages: [{ id: 'wamid.start-1', type: 'text', from: '250700000002', text: { body: 'START' } }] } }] }],
    }).expect(200);

    await new Promise((r) => setTimeout(r, 50));
    const row = await sql.get<{ whatsapp_opt_in: number; whatsapp_opt_out_at: string | null }>('SELECT whatsapp_opt_in, whatsapp_opt_out_at FROM customers WHERE id=?', [customer.id]);
    expect(row?.whatsapp_opt_in).toBe(1);
    expect(row?.whatsapp_opt_out_at).toBeNull();
  });

  it('processes STOP before broker-registration prompts and does not treat YES as re-consent', async () => {
    const emp = await employees.create({ fullName: 'Consent Seller 3', email: 'consent3@example.com', role: 'sales', password: 'a-long-test-password-123' });
    await employeeWhatsAppNumbers.create({ employeeId: emp.id, phoneNumberId: '100000000012', displayNumber: '+250788000012' });
    const customer = await customers.create({ name: 'Pending Broker', phone: '250700000009', sourceType: 'direct' });
    await customers.setWhatsAppOptIn(customer.id, 'test', 'test');
    const application = await brokerApplications.create({ phone: '250700000009', customerId: customer.id });

    await request(app).post('/api/whatsapp/webhook').send({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: '100000000012' }, messages: [{ id: 'wamid.stop-pending', type: 'text', from: '250700000009', text: { body: 'STOP' } }] } }] }],
    }).expect(200);
    await new Promise((r) => setTimeout(r, 50));

    const afterStop = await brokerApplications.get(application.id);
    expect(afterStop?.registrationStep).toBe('awaiting_name');
    const optedOut = await sql.get<{ whatsapp_opt_in: number; whatsapp_opt_out_at: string | null }>('SELECT whatsapp_opt_in, whatsapp_opt_out_at FROM customers WHERE id=?', [customer.id]);
    expect(optedOut?.whatsapp_opt_in).toBe(0);
    expect(optedOut?.whatsapp_opt_out_at).toBeTruthy();

    await request(app).post('/api/whatsapp/webhook').send({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: '100000000012' }, messages: [{ id: 'wamid.yes-not-consent', type: 'text', from: '250700000009', text: { body: 'YES' } }] } }] }],
    }).expect(200);
    await new Promise((r) => setTimeout(r, 50));
    const stillOptedOut = await sql.get<{ whatsapp_opt_in: number; whatsapp_opt_out_at: string | null }>('SELECT whatsapp_opt_in, whatsapp_opt_out_at FROM customers WHERE id=?', [customer.id]);
    expect(stillOptedOut?.whatsapp_opt_in).toBe(0);
    expect(stillOptedOut?.whatsapp_opt_out_at).toBeTruthy();
  });
});
