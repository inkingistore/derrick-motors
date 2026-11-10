import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { employees } from '../db/employees';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';
import { whatsappConversations, whatsappConversationNotes } from '../db/whatsapp-conversations';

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

describe('WhatsApp routing security completion', () => {
  it('employee A cannot access employee B conversation by direct ID', async () => {
    const empA = await employees.create({ fullName: 'Agent A', email: 'a@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const empB = await employees.create({ fullName: 'Agent B', email: 'b@example.com', role: 'sales', password: 'a-long-test-password-123' });
    await employeeWhatsAppNumbers.create({ employeeId: empB.id, phoneNumberId: 'num-b', displayNumber: '+250700000002' });

    const owner = await ownerAgent();
    const conv = await whatsappConversations.create({ customerPhone: '+250700000002', employeeId: empB.id, phoneNumberId: 'num-b' });

    const agentA = request.agent(app);
    await agentA.post('/api/admin/employee-login').send({ email: 'a@example.com', password: 'a-long-test-password-123' }).expect(200);
    await agentA.get(`/api/whatsapp/conversations/${conv.id}`).expect(403);
    await agentA.post(`/api/whatsapp/conversations/${conv.id}/notes`).send({ body: 'note' }).expect(403);
    await agentA.post(`/api/whatsapp/conversations/${conv.id}/transfer`).send({ toEmployeeId: empA.id }).expect(403);

    const agentB = request.agent(app);
    await agentB.post('/api/admin/employee-login').send({ email: 'b@example.com', password: 'a-long-test-password-123' }).expect(200);
    await agentB.get(`/api/whatsapp/conversations/${conv.id}`).expect(200);
  });

  it('owner can access all conversations and notes', async () => {
    const emp = await employees.create({ fullName: 'Agent', email: 'agent@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const conv = await whatsappConversations.create({ customerPhone: '+250700000003', employeeId: emp.id, phoneNumberId: 'num-o' });
    await whatsappConversationNotes.add({ conversationId: conv.id, authorEmployeeId: emp.id, authorLabel: 'Agent', body: 'private note' });

    const owner = await ownerAgent();
    const res = await owner.get(`/api/whatsapp/conversations/${conv.id}`).expect(200);
    expect(res.body.conversation.id).toBe(conv.id);
    expect(res.body.notes).toHaveLength(1);
    expect(res.body.notes[0].body).toBe('private note');
  });

  it('suspended employee cannot access protected WhatsApp endpoints', async () => {
    const emp = await employees.create({ fullName: 'Agent', email: 'agent@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const agent = request.agent(app);
    await agent.post('/api/admin/employee-login').send({ email: 'agent@example.com', password: 'a-long-test-password-123' }).expect(200);
    const owner = await ownerAgent();
    await owner.patch(`/api/admin/employees/${emp.id}/status`).send({ status: 'disabled' }).expect(200);
    await agent.get('/api/whatsapp/conversations').expect(401);
    await agent.get('/api/whatsapp/messages').expect(401);
  });

  it('conversation transfer preserves messages and notes and records history', async () => {
    const empA = await employees.create({ fullName: 'Agent A', email: 'a@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const empB = await employees.create({ fullName: 'Agent B', email: 'b@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const conv = await whatsappConversations.create({ customerPhone: '+250700000004', employeeId: empA.id, phoneNumberId: 'num-a' });
    await whatsappConversationNotes.add({ conversationId: conv.id, authorEmployeeId: empA.id, authorLabel: 'Agent A', body: 'before transfer' });

    const owner = await ownerAgent();
    const transferred = await owner.post(`/api/whatsapp/conversations/${conv.id}/transfer`).send({ toEmployeeId: empB.id, reason: 'handover' }).expect(200);
    expect(transferred.body.conversation.employeeId).toBe(empB.id);

    const detail = await owner.get(`/api/whatsapp/conversations/${conv.id}`).expect(200);
    expect(detail.body.notes).toHaveLength(1);
    expect(detail.body.notes[0].body).toBe('before transfer');

    const events = await sql.all<{ action: string; from_state: string; to_state: string; detail_json: string }>('SELECT action, from_state, to_state, detail_json FROM activity_events WHERE subject_type=? AND subject_id=?', ['whatsapp_conversation', conv.id]);
    expect(events).toHaveLength(1);
    expect(events[0].action).toBe('conversation_transferred');
    expect(events[0].from_state).toBe(String(empA.id));
    expect(events[0].to_state).toBe(String(empB.id));
    expect(JSON.parse(events[0].detail_json || '{}').reason).toBe('handover');
  });

  it('a customer using two employee numbers retains separate conversations', async () => {
    const empA = await employees.create({ fullName: 'Agent A', email: 'a@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const empB = await employees.create({ fullName: 'Agent B', email: 'b@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const phone = '+250700000005';
    const convA = await whatsappConversations.create({ customerPhone: phone, employeeId: empA.id, phoneNumberId: 'num-a' });
    const convB = await whatsappConversations.create({ customerPhone: phone, employeeId: empB.id, phoneNumberId: 'num-b' });
    expect(convA.id).not.toBe(convB.id);
    expect(convA.phoneNumberId).toBe('num-a');
    expect(convB.phoneNumberId).toBe('num-b');
  });

  it('invalid webhook signature is rejected when configured', async () => {
    process.env.WA_APP_SECRET = 'test-secret';
    const res = await request(app).post('/api/whatsapp/webhook').set('X-Hub-Signature-256', 'sha256=bad').send({ entry: [] });
    expect(res.status).toBe(403);
    delete process.env.WA_APP_SECRET;
  });

  it('duplicate webhook wamid does not create duplicate messages', async () => {
    const payload = {
      entry: [{ changes: [{ value: { metadata: { phone_number_id: null }, messages: [{ id: 'dup-2', type: 'text', from: '250700000006', text: { body: 'hello' } }] } }] }],
    };
    await request(app).post('/api/whatsapp/webhook').send(payload).expect(200);
    await request(app).post('/api/whatsapp/webhook').send(payload).expect(200);
    const owner = await (async () => {
      const o = request.agent(app);
      await o.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
      return o;
    })();
    const inbox = await owner.get('/api/whatsapp/messages?phone=250700000006').expect(200);
    const inbound = inbox.body.messages.filter((m: any) => m.direction === 'inbound' && m.wamid === 'dup-2');
    expect(inbound.length).toBe(1);
  });
});
