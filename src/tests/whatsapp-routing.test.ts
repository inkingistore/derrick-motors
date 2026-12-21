import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../services/whatsapp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/whatsapp')>();
  return { ...actual, sendText: vi.fn(), sendTemplate: vi.fn() };
});
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { employees } from '../db/employees';
import { customers } from '../db/customers';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';

let app: ReturnType<typeof createApp>;

async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

async function reset() {
  for (const t of [
    'whatsapp_webhook_events',
    'whatsapp_conversation_notes',
    'whatsapp_conversations',
    'whatsapp_messages',
    'employee_whatsapp_numbers',
    'customers',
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

describe('WhatsApp multi-number routing and security', () => {
  it('requires authentication for number management', async () => {
    const res = await request(app).get('/api/whatsapp/numbers');
    expect(res.status).toBe(401);
  });

  it('allows only the owner to register an employee number', async () => {
    const employee = await employees.create({ fullName: 'Agent', email: 'agent@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const owner = await ownerAgent();
    const created = await owner.post('/api/whatsapp/numbers').send({
      employeeId: employee.id,
      phoneNumberId: '123456789',
      displayNumber: '+250700000000',
    }).expect(201);
    expect(created.body.number.phoneNumberId).toBe('123456789');

    const salesAgent = request.agent(app);
    await salesAgent.post('/api/admin/employee-login').send({ email: 'agent@example.com', password: 'a-long-test-password-123' }).expect(200);
    await salesAgent.post('/api/whatsapp/numbers').send({
      employeeId: employee.id,
      phoneNumberId: '999999999',
      displayNumber: '+250711111111',
    }).expect(403);
  });

  it('enforces D10 conversation visibility (owner/admin, original source seller, support redacted; other sales hidden)', async () => {
    const employeeA = await employees.create({ fullName: 'Agent A', email: 'a@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const employeeB = await employees.create({ fullName: 'Agent B', email: 'b@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const support = await employees.create({ fullName: 'Support Agent', email: 'support@example.com', role: 'support', password: 'a-long-test-password-123' });
    await employeeWhatsAppNumbers.create({ employeeId: employeeA.id, phoneNumberId: '100000000021', displayNumber: '+250700000001' });
    await employeeWhatsAppNumbers.create({ employeeId: employeeB.id, phoneNumberId: '100000000022', displayNumber: '+250700000002' });

    const agentA = request.agent(app);
    await agentA.post('/api/admin/employee-login').send({ email: 'a@example.com', password: 'a-long-test-password-123' }).expect(200);
    const agentB = request.agent(app);
    await agentB.post('/api/admin/employee-login').send({ email: 'b@example.com', password: 'a-long-test-password-123' }).expect(200);
    const supportAgent = request.agent(app);
    await supportAgent.post('/api/admin/employee-login').send({ email: 'support@example.com', password: 'a-long-test-password-123' }).expect(200);

    await request(app).post('/api/whatsapp/webhook').send({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: '100000000021' }, messages: [{ id: 'm-a', type: 'text', from: '250700000001', text: { body: 'hello a' } }] } }] }],
    }).expect(200);

    const owner = await (async () => {
      const o = request.agent(app);
      await o.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
      return o;
    })();
    const allConversations = await owner.get('/api/whatsapp/conversations').expect(200);
    expect(allConversations.body.conversations.length).toBeGreaterThan(0);
    const conversation = allConversations.body.conversations[0];
    const conversationId = conversation.id;

    // Make original source seller explicit/deterministic for this test (Phase 2 D10).
    // The policy uses the linked customer's original source seller; ensure the conversation is linked.
    let customerId = conversation.customerId;
    if (!customerId) {
      const created = await customers.create({ name: 'Inbound A', phone: '+250700000001', whatsapp: '+250700000001' });
      customerId = created.id;
      await sql.run('UPDATE whatsapp_conversations SET customer_id = ? WHERE id = ?', [customerId, conversationId]);
    }
    expect(customerId).toBeTruthy();
    await customers.setOriginalSourceSeller(Number(customerId), employeeA.id, 'owner');

    // Owner/Admin can access.
    const ownerView = await owner.get(`/api/whatsapp/conversations/${conversationId}`).expect(200);
    expect(ownerView.body.conversation.id).toBe(conversationId);

    // Original source seller can access.
    const sourceSellerView = await agentA.get(`/api/whatsapp/conversations/${conversationId}`).expect(200);
    expect(sourceSellerView.body.conversation.id).toBe(conversationId);

    // Support can access but receives redacted view (no phoneNumberId).
    const supportView = await supportAgent.get(`/api/whatsapp/conversations/${conversationId}`).expect(200);
    expect(supportView.body.conversation.id).toBe(conversationId);
    expect(supportView.body.conversation.phoneNumberId).toBeUndefined();

    // Different sales employee cannot access another seller's conversation (hidden as 404).
    await agentB.get(`/api/whatsapp/conversations/${conversationId}`).expect(404);
  });

  it('rejects an invalid webhook signature when configured', async () => {
    process.env.WA_APP_SECRET = 'test-secret';
    const res = await request(app).post('/api/whatsapp/webhook').set('X-Hub-Signature-256', 'sha256=bad').send({ entry: [] });
    expect(res.status).toBe(403);
    delete process.env.WA_APP_SECRET;
  });

  it('does not create duplicate messages for duplicate wamid', async () => {
    const employee = await employees.create({ fullName: 'Agent X', email: 'x@example.com', role: 'sales', password: 'a-long-test-password-123' });
    await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: '100000000023', displayNumber: '+250700000003' });
    const payload = {
      entry: [{ changes: [{ value: { metadata: { phone_number_id: '100000000023' }, messages: [{ id: 'dup-1', type: 'text', from: '250700000003', text: { body: 'hello' } }] } }] }],
    };
    await request(app).post('/api/whatsapp/webhook').send(payload).expect(200);
    await request(app).post('/api/whatsapp/webhook').send(payload).expect(200);
    const messages = await request(app).get('/api/whatsapp/messages?phone=250700000003').set('Cookie', '');
    // Endpoint requires auth; use owner session instead.
    const owner = await (async () => {
      const a = request.agent(app);
      await a.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
      return a;
    })();
    const inbox = await owner.get('/api/whatsapp/messages?phone=250700000003').expect(200);
    const inbound = inbox.body.messages.filter((m: any) => m.direction === 'inbound' && m.wamid === 'dup-1');
    expect(inbound.length).toBe(1);
  });
});
