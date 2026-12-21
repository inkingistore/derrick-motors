import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
// Outbound Meta calls are mocked; the route, window policy, database and authorization remain real.
vi.mock('../services/whatsapp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/whatsapp')>();
  return { ...actual, sendText: vi.fn().mockResolvedValue({ messages: [{ id: 'wamid.mock-text' }] }), sendTemplate: vi.fn().mockResolvedValue({ messages: [{ id: 'wamid.mock-template' }] }) };
});

import { createApp } from '../app';
import { sql } from '../db/connection';
import { employees } from '../db/employees';
import { customers } from '../db/customers';
import { employeeWhatsAppNumbers, numberRegistrationState, isNumberReadyForCloudApi } from '../db/employee-whatsapp-numbers';
import { whatsappConversations, whatsappConversationNotes } from '../db/whatsapp-conversations';
import { whatsappInbox } from '../db/whatsapp-inbox';
import { whatsappInboxEvents } from '../db/whatsapp-inbox-events';
import { whatsappManualSends } from '../db/whatsapp-manual-sends';
import * as whatsappService from '../services/whatsapp';

let app: ReturnType<typeof createApp>;

async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

async function employeeAgent(email: string, password: string) {
  const agent = request.agent(app);
  await agent.post('/api/admin/employee-login').send({ email, password }).expect(200);
  return agent;
}

/** Verify a number through the API with a mocked Meta phone lookup. */
async function verifyNumberMeta(owner: any, number: any) {
  vi.spyOn(whatsappService, 'verifyMetaPhoneNumber').mockResolvedValueOnce({
    id: number.phoneNumberId,
    display_phone_number: number.displayNumber,
    verified_name: 'Derrick Motors',
    quality_rating: 'GREEN',
  });
  await owner.post(`/api/whatsapp/numbers/${number.id}/verify`).send({}).expect(200);
}

/** Register a verified number for the Cloud API with a mocked Graph API call. */
async function registerNumberForCloudApi(owner: any, number: any, pin = '123456') {
  vi.spyOn(whatsappService, 'registerWhatsAppNumber').mockResolvedValueOnce(undefined as unknown as void);
  await owner.post(`/api/whatsapp/numbers/${number.id}/register`).send({ pin }).expect(200);
  expect(whatsappService.registerWhatsAppNumber).toHaveBeenCalledWith({ phoneNumberId: number.phoneNumberId, pin });
}

async function reset() {
  for (const t of [
    'whatsapp_inbox_events',
    'whatsapp_webhook_events',
    'whatsapp_manual_sends',
    'whatsapp_conversation_notes',
    'whatsapp_messages',
    'whatsapp_conversations',
    'employee_whatsapp_numbers',
    'customers',
    'employees',
    'whatsapp_templates',
    'rate_limits',
  ]) {
    await sql.run(`DELETE FROM ${t}`).catch(() => {});
  }
}

const originalFetch = globalThis.fetch;
let fetchMock = vi.fn();
function mockMetaOk(id = 'wamid.mock-text') { fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ messages: [{ id }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })); }
function mockMetaTimeout() { const e = new Error('aborted'); e.name = 'AbortError'; fetchMock.mockRejectedValueOnce(e); }

afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

beforeEach(async () => {
  fetchMock = vi.fn();
  globalThis.fetch = fetchMock;
  process.env.WA_ACCESS_TOKEN = 'test-meta-token';
  vi.mocked(whatsappService.sendText).mockReset();
  vi.mocked(whatsappService.sendTemplate).mockReset();
  delete process.env.WA_ACCESS_TOKEN;
  delete process.env.WA_ALLOW_GLOBAL_TOKEN_FALLBACK;
  app = createApp();
  await reset();
});

describe('WhatsApp routing security completion', () => {
  it('isolates seller conversations by original source and hides cross-seller direct access', async () => {
    const empA = await employees.create({ fullName: 'Agent A', email: 'a@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const empB = await employees.create({ fullName: 'Agent B', email: 'b@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const numberB = await employeeWhatsAppNumbers.create({ employeeId: empB.id, phoneNumberId: 'num-b', displayNumber: '+250700000002' });
    await employeeWhatsAppNumbers.markReady(numberB.id);

    const customer = await customers.create({ name: 'B Customer', phone: '+250700000002', whatsapp: '+250700000002' });
    await customers.setOriginalSourceSeller(customer.id, empB.id, 'owner');
    const conv = await whatsappConversations.create({ customerPhone: '+250700000002', customerId: customer.id, employeeId: empB.id, phoneNumberId: 'num-b' });
    await whatsappInbox.record({ wamid: 'wamid.source-window', phone: conv.customerPhone, direction: 'inbound', body: 'Hello', phoneNumberId: numberB.phoneNumberId, employeeId: empB.id, conversationId: conv.id });

    // A different seller cannot see or probe B's conversation.
    const agentA = request.agent(app);
    await agentA.post('/api/admin/employee-login').send({ email: 'a@example.com', password: 'a-long-test-password-123' }).expect(200);
    await agentA.get('/api/whatsapp/conversations').expect(200).then((res) => expect(res.body.conversations.some((row: any) => row.id === conv.id)).toBe(false));
    await agentA.get(`/api/whatsapp/conversations/${conv.id}`).expect(404);
    await agentA.get(`/api/whatsapp/conversations/${conv.id}/messages`).expect(404);
    await agentA.post(`/api/whatsapp/conversations/${conv.id}/notes`).send({ body: 'leak attempt' }).expect(404);
    await agentA.post(`/api/whatsapp/conversations/${conv.id}/reply`).set('Idempotency-Key', 'cross-seller-reply-0001').send({ body: 'Nope' }).expect(404);
    expect(whatsappService.sendText).not.toHaveBeenCalled();

    // Original source seller can work it.
    process.env.WA_ACCESS_TOKEN = 'legacy-global-token';
    mockMetaOk('wamid.shared-reply');
    const agentB = request.agent(app);
    await agentB.post('/api/admin/employee-login').send({ email: 'b@example.com', password: 'a-long-test-password-123' }).expect(200);
    const agentBDetail = await agentB.get(`/api/whatsapp/conversations/${conv.id}`).expect(200);
    expect(agentBDetail.body.conversation.id).toBe(conv.id);
    await agentB.post(`/api/whatsapp/conversations/${conv.id}/notes`).send({ body: 'shared team note' }).expect(201);
    await agentB.post(`/api/whatsapp/conversations/${conv.id}/reply`).set('Idempotency-Key', 'shared-reply-test-key-0001').send({ body: 'Shared team reply' }).expect(201);
    expect(fetchMock).toHaveBeenCalled();
    const fetchCall = fetchMock.mock.calls.at(-1);
    expect(fetchCall).toBeDefined();
    if (!fetchCall) throw new Error('Expected WhatsApp transport fetch call');
    const fetchUrl = String(fetchCall[0] || '');
    const senderId = fetchUrl.split('/').slice(-2)[0];
    const payload = JSON.parse(String(fetchCall[1]?.body || '{}'));
    const token = String((fetchCall[1]?.headers?.Authorization || '')).replace(/^Bearer\s+/, '');
    expect(senderId).toBe(numberB.phoneNumberId);
    expect(String(payload?.to || '')).toContain('250700000002');
    expect(String(payload?.text?.body || '')).toBe('Shared team reply');
    expect(token).toBe('legacy-global-token');
    const detail = await agentB.get(`/api/whatsapp/conversations/${conv.id}`).expect(200);
    expect(detail.body.notes).toHaveLength(1);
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

  it('reconciles an ambiguous manual send when a real Meta status receipt arrives', async () => {
    const created = await whatsappManualSends.createOrGet({ idempotencyKey: 'manual-reconcile-test-key-0001', conversationId: 1, employeeId: null, phoneNumberId: 'manual-reconcile-phone', recipientPhone: '+250700000011', messageType: 'text', payload: { messageType: 'text', body: 'Receipt recovery' } });
    await whatsappManualSends.markAmbiguous(created.event.id, 'manual-reconcile-test-key-0001', 'Meta accepted but local write failed', 'wamid.manual-reconcile');
    await whatsappService.handleStatusUpdates({ entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.manual-reconcile', status: 'delivered' }] } }] }] });
    const reconciled = await whatsappManualSends.createOrGet({ idempotencyKey: 'manual-reconcile-test-key-0001', conversationId: 1, employeeId: null, phoneNumberId: 'manual-reconcile-phone', recipientPhone: '+250700000011', messageType: 'text', payload: { messageType: 'text', body: 'Receipt recovery' } });
    expect(reconciled.event.status).toBe('SENT');
    expect((await whatsappInbox.list({ phone: '+250700000011', phoneNumberId: 'manual-reconcile-phone' })).some((message) => message.wamid === 'wamid.manual-reconcile' && message.deliveryStatus === 'delivered')).toBe(true);
  });

  it('parks uncertain manual replies and prevents duplicate sends until owner review', async () => {
    const owner = await ownerAgent();
    process.env.WA_ACCESS_TOKEN = 'legacy-global-token';
    const employee = await employees.create({ fullName: 'Manual Send Agent', email: 'manual-send@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const number = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: 'manual-send-phone', displayNumber: '+250700000010' });
    await employeeWhatsAppNumbers.markReady(number.id);
    const customer = await customers.create({ name: 'Manual Send Customer', phone: '+250700000010', whatsapp: '+250700000010' });
    await customers.setOriginalSourceSeller(customer.id, employee.id, 'owner');
    const conversation = await whatsappConversations.getOrCreate({ customerPhone: customer.phone!, customerId: customer.id, employeeId: employee.id, phoneNumberId: number.phoneNumberId });
    await whatsappInbox.record({ wamid: 'wamid.manual-window', phone: customer.phone!, direction: 'inbound', body: 'Hi', phoneNumberId: number.phoneNumberId, employeeId: employee.id, conversationId: conversation.id });
    mockMetaTimeout();

    const agent = await employeeAgent('manual-send@example.com', 'a-long-test-password-123');
    await agent.post(`/api/whatsapp/conversations/${conversation.id}/reply`).set('Idempotency-Key', 'manual-send-ambiguous-key-0001').send({ body: 'Hello' }).expect(202);
    await agent.post(`/api/whatsapp/conversations/${conversation.id}/reply`).set('Idempotency-Key', 'manual-send-ambiguous-key-0001').send({ body: 'Hello' }).expect(409);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const pending = await owner.get('/api/whatsapp/manual-sends/ambiguous').expect(200);
    expect(pending.body.events).toHaveLength(1);
    await owner.post(`/api/whatsapp/manual-sends/${pending.body.events[0].id}/review`).send({ note: 'Checked Meta inbox; no automatic resend' }).expect(200);
    expect((await owner.get('/api/whatsapp/manual-sends/ambiguous')).body.events).toHaveLength(0);
  });

  it('only marks a WhatsApp number verified (not connected) after successful Meta verification', async () => {
    const owner = await ownerAgent();
    const employee = await employees.create({ fullName: 'Meta Number Owner', email: 'meta-number@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const number = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: '123456789012345', wabaId: '1234567890', displayNumber: '+250700000020' });
    await owner.patch(`/api/whatsapp/numbers/${number.id}`).send({ connectionStatus: 'connected' }).expect(400);
    vi.spyOn(whatsappService, 'verifyMetaPhoneNumber').mockResolvedValueOnce({ id: '123456789012345', display_phone_number: '+250700000020', verified_name: 'Derrick Motors', quality_rating: 'GREEN' });
    const response = await owner.post(`/api/whatsapp/numbers/${number.id}/verify`).send({}).expect(200);
    expect(response.body.number.connectionStatus).toBe('pending');
    expect(response.body.number.verificationStatus).toBe('verified');
    expect(whatsappService.verifyMetaPhoneNumber).toHaveBeenCalledWith('123456789012345');
    const stored = await employeeWhatsAppNumbers.get(number.id);
    expect(stored).toMatchObject({ connectionStatus: 'pending', verificationStatus: 'verified' });
    expect(numberRegistrationState(stored!)).toBe('verified');
  });

  it('keeps a WhatsApp number local when Meta verification fails', async () => {
    const owner = await ownerAgent();
    const employee = await employees.create({ fullName: 'Meta Fail Owner', email: 'meta-fail@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const number = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: '123456789012346', displayNumber: '+250700000021' });
    vi.spyOn(whatsappService, 'verifyMetaPhoneNumber').mockRejectedValueOnce(new Error('Meta verify exploded'));
    const response = await owner.post(`/api/whatsapp/numbers/${number.id}/verify`).send({}).expect(400);
    expect(response.body.error).toContain('Meta verify exploded');
    const stored = await employeeWhatsAppNumbers.get(number.id);
    expect(stored!).toMatchObject({ connectionStatus: 'pending', verificationStatus: 'failed' });
    expect(numberRegistrationState(stored!)).toBe('local');
  });

  it('rejects Cloud API registration before Meta verification', async () => {
    const owner = await ownerAgent();
    const employee = await employees.create({ fullName: 'Register Before Verify Owner', email: 'register-before@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const number = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: '123456789012347', displayNumber: '+250700000022' });
    await owner.post(`/api/whatsapp/numbers/${number.id}/register`).send({ pin: '123456' }).expect(409);
    const stored = await employeeWhatsAppNumbers.get(number.id);
    expect(stored!).toMatchObject({ connectionStatus: 'pending', verificationStatus: 'unverified', cloudApiRegistered: false });
    expect(numberRegistrationState(stored!)).toBe('local');
  });

  it('rejects an invalid Cloud API registration PIN', async () => {
    const owner = await ownerAgent();
    const employee = await employees.create({ fullName: 'Bad Pin Owner', email: 'bad-pin@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const number = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: '123456789012348', displayNumber: '+250700000023' });
    await verifyNumberMeta(owner, number);
    const response = await owner.post(`/api/whatsapp/numbers/${number.id}/register`).send({ pin: '1234' });
    expect(response.status).toBe(400);
    expect(response.body.error).toBe('A 6-digit registration PIN is required');
  });

  it('keeps a number unregistered when the Cloud API registration call fails', async () => {
    const owner = await ownerAgent();
    const employee = await employees.create({ fullName: 'Register Failure Owner', email: 'register-failure@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const number = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: '123456789012349', displayNumber: '+250700000024' });
    await verifyNumberMeta(owner, number);
    vi.spyOn(whatsappService, 'registerWhatsAppNumber').mockRejectedValueOnce(new Error('Meta register failed'));
    const response = await owner.post(`/api/whatsapp/numbers/${number.id}/register`).send({ pin: '123456' });
    expect(response.status).toBe(400);
    expect(response.body.error).toContain('Meta register failed');
    expect(whatsappService.registerWhatsAppNumber).toHaveBeenCalledWith({ phoneNumberId: number.phoneNumberId, pin: '123456' });
    const stored = await employeeWhatsAppNumbers.get(number.id);
    expect(stored!).toMatchObject({ connectionStatus: 'pending', verificationStatus: 'verified', cloudApiRegistered: false });
    expect(numberRegistrationState(stored!)).toBe('verified');
  });

  it('registers a verified number for the Cloud API once the service accepts the registration', async () => {
    const owner = await ownerAgent();
    const employee = await employees.create({ fullName: 'Register Success Owner', email: 'register-success@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const number = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: '123456789012350', displayNumber: '+250700000025' });
    await verifyNumberMeta(owner, number);
    await registerNumberForCloudApi(owner, number);
    const stored = await employeeWhatsAppNumbers.get(number.id);
    expect(stored!).toMatchObject({ connectionStatus: 'pending', verificationStatus: 'verified', cloudApiRegistered: true });
    expect(numberRegistrationState(stored!)).toBe('registered');
  });

  it('rejects connecting a number that is not registered for the Cloud API', async () => {
    const owner = await ownerAgent();
    const employee = await employees.create({ fullName: 'Connect Early Owner', email: 'connect-early@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const number = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: '123456789012351', displayNumber: '+250700000026' });
    const response = await owner.post(`/api/whatsapp/numbers/${number.id}/connect`).send({});
    expect(response.status).toBe(409);
    expect(response.body.error).toContain('Register the number for the Cloud API before connecting it');
  });

  it('connects a verified and Cloud API registered number', async () => {
    const owner = await ownerAgent();
    const employee = await employees.create({ fullName: 'Connect Success Owner', email: 'connect-success@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const number = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: '123456789012352', displayNumber: '+250700000027' });
    await verifyNumberMeta(owner, number);
    await registerNumberForCloudApi(owner, number);
    await owner.post(`/api/whatsapp/numbers/${number.id}/connect`).send({}).expect(200);
    const stored = await employeeWhatsAppNumbers.get(number.id);
    expect(stored!).toMatchObject({ connectionStatus: 'connected', verificationStatus: 'verified', cloudApiRegistered: true });
    expect(isNumberReadyForCloudApi(stored!)).toBe(true);
    expect(numberRegistrationState(stored!)).toBe('ready');
  });

  it('rejects a duplicate WhatsApp number (phoneNumberId already registered)', async () => {
    const owner = await ownerAgent();
    const created = await owner.post('/api/whatsapp/numbers').send({
      phoneNumberId: '123456789012353',
      displayNumber: '+250700000028',
    }).expect(201);
    const duplicate = await owner.post('/api/whatsapp/numbers').send({
      phoneNumberId: '123456789012353',
      displayNumber: '+250700000029',
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toContain('already registered');
    expect(created.body.number.phoneNumberId).toBe('123456789012353');
  });

  it('syncs actual Meta template approval states into the local send registry', async () => {
    const owner = await ownerAgent();
    const employee = await employees.create({ fullName: 'WhatsApp Number Owner', email: 'template-number@example.com', role: 'sales', password: 'a-long-test-password-123' });
    await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: 'template-phone-id', wabaId: '1234567890', displayNumber: '+250700000009' });
    await sql.run("INSERT INTO whatsapp_templates (name, language, status, parameter_count) VALUES (?,?,?,?)", ['deleted_old_template', 'en_US', 'APPROVED', 0]);
    vi.spyOn(whatsappService, 'fetchMetaMessageTemplates').mockResolvedValueOnce([
      { id: 'meta-template-1', name: 'vehicle_request', language: 'en_US', status: 'APPROVED', components: [{ type: 'BODY', text: 'Hello {{1}}, vehicle {{2}} is available' }] },
      { id: 'meta-template-2', name: 'pending_notice', language: 'en_US', status: 'PENDING', components: [{ type: 'BODY', text: 'Hello {{1}}' }] },
      { id: 'meta-template-3', name: 'named_template', language: 'en_US', status: 'APPROVED', parameter_format: 'NAMED', components: [{ type: 'BODY', text: 'Hello {{customer_name}}' }] },
      { id: 'meta-template-4', name: 'header_parameter_template', language: 'en_US', status: 'APPROVED', components: [{ type: 'HEADER', format: 'TEXT', text: 'Hello {{1}}' }, { type: 'BODY', text: 'Body' }] },
    ]);
    const response = await owner.post('/api/whatsapp/templates/sync').send({}).expect(200);
    expect(response.body.synced).toBe(4);
    const approved = await sql.get<{ status: string; parameter_count: number }>("SELECT status, parameter_count FROM whatsapp_templates WHERE name='vehicle_request' AND language='en_US'");
    const pending = await sql.get<{ status: string; parameter_count: number }>("SELECT status, parameter_count FROM whatsapp_templates WHERE name='pending_notice' AND language='en_US'");
    expect(approved).toMatchObject({ status: 'APPROVED', parameter_count: 2 });
    expect(pending).toMatchObject({ status: 'PENDING', parameter_count: 1 });
    expect((await sql.get<{ status: string; parameter_count: number }>("SELECT status, parameter_count FROM whatsapp_templates WHERE name='named_template' AND language='en_US'"))).toMatchObject({ status: 'PENDING', parameter_count: 0 });
    const templateRow = await sql.get<{ id: number }>("SELECT id FROM whatsapp_templates WHERE name='pending_notice' AND language='en_US'");
    await owner.patch(`/api/whatsapp/templates/${templateRow!.id}`).send({ status: 'APPROVED' }).expect(400);
    expect((await sql.get<{ status: string; parameter_count: number }>("SELECT status, parameter_count FROM whatsapp_templates WHERE name='header_parameter_template' AND language='en_US'"))).toMatchObject({ status: 'PENDING', parameter_count: 0 });
    expect((await sql.get<{ status: string }>("SELECT status FROM whatsapp_templates WHERE name='deleted_old_template' AND language='en_US'"))?.status).toBe('PENDING');
  });

  it('finance employees cannot access the shared WhatsApp inbox', async () => {
    const finance = await employees.create({ fullName: 'Finance Agent', email: 'finance@example.com', role: 'finance', password: 'a-long-test-password-123' });
    const agent = request.agent(app);
    await agent.post('/api/admin/employee-login').send({ email: 'finance@example.com', password: 'a-long-test-password-123' }).expect(200);
    await agent.get('/api/whatsapp/conversations').expect(403);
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
    await whatsappInbox.record({ wamid: 'wamid.number-a', phone, direction: 'inbound', body: 'Message to A', phoneNumberId: 'num-a', employeeId: empA.id });
    await whatsappInbox.record({ wamid: 'wamid.number-b', phone, direction: 'inbound', body: 'Message to B', phoneNumberId: 'num-b', employeeId: empB.id });
    expect((await whatsappInbox.list({ phone, phoneNumberId: 'num-a' })).map((m) => m.wamid)).toEqual(['wamid.number-a']);
    expect((await whatsappInbox.list({ phone, phoneNumberId: 'num-b' })).map((m) => m.wamid)).toEqual(['wamid.number-b']);
  });

  it('blocks free-form manual replies when the 24-hour service window is closed', async () => {
    process.env.WA_ACCESS_TOKEN = 'legacy-global-token';
    const employee = await employees.create({ fullName: 'Reply Agent', email: 'reply@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const number = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: 'num-reply', displayNumber: '+250700000010' });
    await employeeWhatsAppNumbers.markReady(number.id);
    const conversation = await whatsappConversations.create({ customerPhone: '+250700000011', employeeId: employee.id, phoneNumberId: number.phoneNumberId });
    const owner = await ownerAgent();

    const response = await owner.post(`/api/whatsapp/conversations/${conversation.id}/reply`).send({ body: 'Hello again' }).expect(409);
    expect(response.body.code).toBe('whatsapp_template_required');
    expect(vi.mocked(whatsappService.sendText)).not.toHaveBeenCalled();
  });

  it('sends only locally approved templates through the template reply endpoint', async () => {
    process.env.WA_ACCESS_TOKEN = 'legacy-global-token';
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ messages: [{ id: 'wamid.manual-template' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const employee = await employees.create({ fullName: 'Reply Agent', email: 'reply2@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const number = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: 'num-template', displayNumber: '+250700000012' });
    await employeeWhatsAppNumbers.markReady(number.id);
    const conversation = await whatsappConversations.create({ customerPhone: '+250700000013', employeeId: employee.id, phoneNumberId: number.phoneNumberId });
    await sql.run("INSERT INTO whatsapp_templates (name, language, status, parameter_count) VALUES (?,?,?,?)", ['approved_reply', 'en', 'APPROVED', 1]);
    const owner = await ownerAgent();

    const response = await owner.post(`/api/whatsapp/conversations/${conversation.id}/template`).set('Idempotency-Key', 'template-reply-test-key-0001').send({ name: 'approved_reply', language: 'en', parameters: ['Hello'] }).expect(201);
    expect(fetchMock).toHaveBeenCalled();
    const fetchCallT = fetchMock.mock.calls.at(-1);
    expect(fetchCallT).toBeDefined();
    if (!fetchCallT) throw new Error('Expected WhatsApp transport fetch call');
    const fetchUrlT = String(fetchCallT[0] || '');
    const senderIdT = fetchUrlT.split('/').slice(-2)[0];
    const payloadT = JSON.parse(String(fetchCallT[1]?.body || '{}'));
    const tokenT = String((fetchCallT[1]?.headers?.Authorization || '')).replace(/^Bearer\s+/, '');
    expect(senderIdT).toBe(number.phoneNumberId);
    expect(String(payloadT?.to || '')).toContain('250700000013');
    expect(payloadT?.type).toBe('template');
    expect(payloadT?.template?.name).toBe('approved_reply');
    expect(payloadT?.template?.language?.code).toBe('en');
    expect(tokenT).toBe('legacy-global-token');
    expect(response.body.message.messageType).toBe('template');
  });

  it('rejects a stale/unregistered conversation sender with no fallback rewrite', async () => {
    process.env.WA_ACCESS_TOKEN = 'legacy-global-token';
    const employee = await employees.create({ fullName: 'Repair Agent', email: 'repair@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const number = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: 'production-phone', displayNumber: '+250700000031' });
    await employeeWhatsAppNumbers.markReady(number.id);
    const conversation = await whatsappConversations.create({ customerPhone: '+250700000030', phoneNumberId: 'stale-test-number', employeeId: null });
    await whatsappInbox.record({
      wamid: 'wamid.stale-inbound', phone: conversation.customerPhone, direction: 'inbound',
      body: 'Still here', phoneNumberId: 'stale-test-number', conversationId: conversation.id,
    });
    const owner = await ownerAgent();

    const response = await owner.post(`/api/whatsapp/conversations/${conversation.id}/reply`)
      .set('Idempotency-Key', 'stale-sender-repair-key-0001')
      .send({ body: 'Repaired reply' })
      .expect(409);

    expect(response.body.code).toBe('whatsapp_number_unregistered');
    expect(whatsappService.sendText).not.toHaveBeenCalled();
    // Exact receiving number preserved; no silent rewrite to another number.
    expect((await whatsappConversations.get(conversation.id))?.phoneNumberId).toBe('stale-test-number');
  });

  it('does not silently rewrite a conversation to a different receiving number', async () => {
    const conversation = await whatsappConversations.create({
      customerPhone: '+250700000032',
      phoneNumberId: 'stale-company-number',
      employeeId: null,
    });

    // Exact-number routing: a different receiving number must not reuse the thread.
    const found = await whatsappConversations.findOpen(conversation.customerPhone, 'production-company-number', null);
    expect(found).toBeNull();

    const separate = await whatsappConversations.getOrCreate({
      customerPhone: conversation.customerPhone,
      phoneNumberId: 'production-company-number',
      employeeId: null,
    });
    expect(separate.id).not.toBe(conversation.id);
    expect((await whatsappConversations.get(conversation.id))?.phoneNumberId).toBe('stale-company-number');
    expect(separate.phoneNumberId).toBe('production-company-number');
  });

  it('does not bypass a registered but unverified number with an unrelated fallback', async () => {
    const employee = await employees.create({ fullName: 'Broken Number Agent', email: 'broken-number@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const broken = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: 'broken-phone', displayNumber: '+250700000040' });
    const healthy = await employeeWhatsAppNumbers.create({ employeeId: null, phoneNumberId: 'healthy-phone', displayNumber: '+250700000041' });
    await employeeWhatsAppNumbers.markReady(healthy.id);
    const conversation = await whatsappConversations.create({ customerPhone: '+250700000042', phoneNumberId: broken.phoneNumberId, employeeId: employee.id });
    await whatsappInbox.record({
      wamid: 'wamid.broken-window', phone: conversation.customerPhone, direction: 'inbound',
      body: 'Hello', phoneNumberId: broken.phoneNumberId, conversationId: conversation.id,
    });
    const owner = await ownerAgent();

    const response = await owner.post(`/api/whatsapp/conversations/${conversation.id}/reply`)
      .set('Idempotency-Key', 'broken-sender-key-0001')
      .send({ body: 'Hello?' })
      .expect(409);

    expect(response.body.code).toBe('whatsapp_number_not_ready');
    expect(response.body.error).toContain('not verified and connected');
    expect(whatsappService.sendText).not.toHaveBeenCalled();
  });

  it('persists non-text inbound messages so media appears in the inbox', async () => {
    const owner = await ownerAgent();
    const employee = await employees.create({ fullName: 'Media Agent', email: 'media@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const number = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: '100000000000050', displayNumber: '+250700000050' });
    await verifyNumberMeta(owner, number);
    const payload = {
      entry: [{
        changes: [{
          value: {
            metadata: { phone_number_id: number.phoneNumberId },
            messages: [{ id: 'wamid.image-1', type: 'image', from: '250700000050', image: { caption: 'Vehicle photo' } }],
          },
        }],
      }],
    };
    await request(app).post('/api/whatsapp/webhook').send(payload).expect(200);

    const row = await sql.get<{ body: string; message_type: string }>('SELECT body, message_type FROM whatsapp_messages WHERE wamid=?', ['wamid.image-1']);
    expect(row).toMatchObject({ body: 'Vehicle photo', message_type: 'image' });
    const event = await sql.get<{ id: number }>('SELECT id FROM whatsapp_inbox_events ORDER BY id DESC LIMIT 1');
    expect(event).toBeTruthy();
  });

  it('durably appends and pages inbox events by sequence id', async () => {
    const first = await whatsappInboxEvents.append({ type: 'whatsapp:update', reason: 'test-one', conversationId: 5, payload: { hello: 'world' } });
    const second = await whatsappInboxEvents.append({ type: 'whatsapp:update', reason: 'test-two' });
    expect(second).toBeGreaterThan(first);
    expect(await whatsappInboxEvents.latestId()).toBeGreaterThanOrEqual(second);
    const events = await whatsappInboxEvents.after(first - 1, 10);
    expect(events.map((event) => event.id)).toEqual([first, second]);
    expect(events[0].payload).toMatchObject({ hello: 'world' });
    expect(events[0].conversationId).toBe(5);
  });

  it('invalid webhook signature is rejected when configured', async () => {
    process.env.WA_APP_SECRET = 'test-secret';
    const res = await request(app).post('/api/whatsapp/webhook').set('X-Hub-Signature-256', 'sha256=bad').send({ entry: [] });
    expect(res.status).toBe(403);
    delete process.env.WA_APP_SECRET;
  });

  it('duplicate webhook wamid does not create duplicate messages', async () => {
    const ownerSetup = await ownerAgent();
    const employee = await employees.create({ fullName: 'Dup Agent', email: 'dup@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const number = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: '100000000000006', displayNumber: '+250700000006' });
    await verifyNumberMeta(ownerSetup, number);
    const payload = {
      entry: [{ changes: [{ value: { metadata: { phone_number_id: number.phoneNumberId }, messages: [{ id: 'dup-2', type: 'text', from: '250700000006', text: { body: 'hello' } }] } }] }],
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
