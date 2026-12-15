import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

/**
 * Controlled end-to-end coverage of the operational WhatsApp path.
 *
 * The app, the real distribution pipeline, the real webhook queue and the real
 * Meta HTTP client all run. Only the network endpoint is replaced by a loopback
 * mock, so no real WhatsApp message can be sent. The test covers:
 *
 *   broker registration → owner approval (no implicit consent)
 *   consent STOP / START
 *   free-form send inside the 24-hour window
 *   approved template send outside the window (after Meta template sync)
 *   429 retry with backoff resumed by the cron route
 *   5xx → AMBIGUOUS → never resent → explicit owner resolution
 *   delivery receipts settling a SENT distribution
 */

vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });

const PHONE_NUMBER_ID = '123456789012345';
const WABA_ID = '987654321098765';
const APP_SECRET = 'test-app-secret';
const VERIFY_TOKEN = 'test-verify-token';

type SendMode = 'success' | '429' | '500' | 'unreadable';
interface RecordedRequest { method: string; path: string; body: any }

let server: http.Server;
let baseUrl = '';
let recorded: RecordedRequest[] = [];
let sendMode: SendMode = 'success';
let wamidCounter = 0;

let app: any;
let sql: any;
let customers: any;
let customerRoles: any;
let employees: any;
let whatsappInbox: any;

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function startMock(): Promise<void> {
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const raw = await readBody(req);
    let body: any = null;
    if (raw) {
      try { body = JSON.parse(raw); } catch { body = raw; }
    }
    recorded.push({ method: req.method || '', path: url.pathname, body });
    res.setHeader('Content-Type', 'application/json');

    // Phone Number verification: GET /<version>/<phone-number-id>
    if (req.method === 'GET' && /^\/v\d+\.\d+\/\d+$/.test(url.pathname)) {
      const id = url.pathname.split('/').pop();
      res.end(JSON.stringify({
        id,
        display_phone_number: '+250 788 000 000',
        verified_name: 'Derrick Motors Test',
        quality_rating: 'GREEN',
        platform_type: 'CLOUD_API',
      }));
      return;
    }

    // Approved template catalogue.
    if (req.method === 'GET' && url.pathname.endsWith('/message_templates')) {
      res.end(JSON.stringify({
        data: [{
          id: 'tpl-1',
          name: 'vehicle_request',
          language: 'en',
          status: 'APPROVED',
          category: 'UTILITY',
          components: [{ type: 'BODY', text: 'Vehicle request {{1}}' }],
        }],
      }));
      return;
    }

    // Outbound message.
    if (req.method === 'POST' && url.pathname.endsWith('/messages')) {
      if (sendMode === '429') {
        res.statusCode = 429;
        res.end(JSON.stringify({ error: { message: 'Rate limit reached', code: 130429 } }));
        return;
      }
      if (sendMode === '500') {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: { message: 'Temporary Meta server error' } }));
        return;
      }
      if (sendMode === 'unreadable') {
        res.statusCode = 200;
        res.end('not-json');
        return;
      }
      const id = `wamid.mock-${++wamidCounter}`;
      res.end(JSON.stringify({
        messaging_product: 'whatsapp',
        contacts: [{ wa_id: String(body?.to || '') }],
        messages: [{ id }],
      }));
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: { message: 'not found' } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function resetTables(): Promise<void> {
  for (const table of [
    'whatsapp_manual_sends',
    'whatsapp_webhook_events',
    'vehicle_request_distributions',
    'vehicle_request_brokers',
    'vehicle_requests',
    'whatsapp_templates',
    'whatsapp_conversation_notes',
    'whatsapp_messages',
    'whatsapp_conversations',
    'employee_whatsapp_numbers',
    'customer_consent_events',
    'customer_roles',
    'broker_applications',
    'customers',
    'activity_events',
    'employees',
    'rate_limits',
  ]) {
    await sql.run(`DELETE FROM ${table}`).catch(() => {});
  }
}

async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

function webhookPayload(from: string, text: string, id: string) {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: WABA_ID,
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '250788000000', phone_number_id: PHONE_NUMBER_ID },
          messages: [{
            from,
            id,
            timestamp: String(Math.floor(Date.now() / 1000)),
            type: 'text',
            text: { body: text },
          }],
        },
      }],
    }],
  };
}

function statusPayload(wamid: string, status: string) {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: WABA_ID,
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '250788000000', phone_number_id: PHONE_NUMBER_ID },
          statuses: [{
            id: wamid,
            status,
            timestamp: String(Math.floor(Date.now() / 1000)),
            recipient_id: '250788000000',
          }],
        },
      }],
    }],
  };
}

async function postWebhook(payload: any) {
  const raw = JSON.stringify(payload);
  const signature = `sha256=${crypto.createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`;
  return request(app)
    .post('/api/whatsapp/webhook')
    .set('X-Hub-Signature-256', signature)
    .send(payload)
    .expect(200);
}

async function setupNumber(owner: any): Promise<number> {
  const employee = await employees.create({
    fullName: 'Test Agent',
    email: 'agent@example.com',
    role: 'sales',
    password: 'a-long-test-password-123',
  });
  const created = await owner.post('/api/whatsapp/numbers').send({
    employeeId: employee.id,
    phoneNumberId: PHONE_NUMBER_ID,
    displayNumber: '+250788000000',
    wabaId: WABA_ID,
  }).expect(201);
  const numberId = created.body.number.id;
  await owner.post(`/api/whatsapp/numbers/${numberId}/verify`).expect(200);
  // Verification alone only marks the number verified; the operational path
  // also requires it to be registered for the Cloud API and connected.
  const employeeWhatsAppNumbers = (await import('../db/employee-whatsapp-numbers.js')).employeeWhatsAppNumbers;
  const stored = await employeeWhatsAppNumbers.get(numberId);
  expect(stored).not.toBeNull();
  await employeeWhatsAppNumbers.markReady(numberId);
  return numberId;
}

async function createBroker(name: string, phone: string, opts: { optIn?: boolean; windowOpen?: boolean } = {}) {
  const customer = await customers.create({ name, phone, sourceType: 'direct' });
  await customerRoles.grant(customer.id, 'BROKER', 'owner');
  if (opts.optIn !== false) await customers.setWhatsAppOptIn(customer.id, 'owner', 'owner');
  if (opts.windowOpen) {
    await whatsappInbox.record({
      wamid: `wamid.inbound-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      phone: phone.replace(/\D/g, ''),
      direction: 'inbound',
      body: 'Hello',
      phoneNumberId: PHONE_NUMBER_ID,
    });
  }
  return customer;
}

async function createOpenRequest(owner: any, numberId: number, brokerId: number, extra: Record<string, unknown> = {}): Promise<number> {
  const created = await owner.post('/api/vehicle-requests').send({
    make: 'BYD',
    model: 'Dolphin',
    budgetRwf: 20000000,
    currency: 'RWF',
    preferredLocation: 'Kigali',
    whatsappNumberId: numberId,
    ...extra,
  }).expect(201);
  const requestId = created.body.request.id;
  await owner.post(`/api/vehicle-requests/${requestId}/brokers`).send({ brokerIds: [brokerId] }).expect(200);
  await owner.patch(`/api/vehicle-requests/${requestId}/status`).send({ status: 'OPEN' }).expect(200);
  return requestId;
}

async function distributions(owner: any, requestId: number): Promise<any[]> {
  const response = await owner.get(`/api/vehicle-requests/${requestId}/distributions`).expect(200);
  return response.body.distributions;
}

function sentMessagesTo(phone: string): RecordedRequest[] {
  const normalized = phone.replace(/\D/g, '');
  return recorded.filter((entry) => entry.method === 'POST'
    && entry.path.endsWith('/messages')
    && String(entry.body?.to || '') === normalized);
}

let owner: any;
let numberId: number;

beforeAll(async () => {
  await startMock();
  process.env.WA_ACCESS_TOKEN = 'test-access-token';
  process.env.WA_PHONE_NUMBER_ID = PHONE_NUMBER_ID;
  process.env.WA_VERIFY_TOKEN = VERIFY_TOKEN;
  process.env.WA_APP_SECRET = APP_SECRET;
  process.env.WA_API_VERSION = 'v26.0';
  process.env.WA_GRAPH_BASE_URL = baseUrl;
  process.env.WA_API_TIMEOUT_MS = '1000';
  // Keep the cron route callable in the test environment even if a local .env
  // happens to define a secret.
  process.env.CRON_SECRET = '';

  const appModule = await import('../app.js');
  app = appModule.createApp();
  sql = (await import('../db/connection.js')).sql;
  customers = (await import('../db/customers.js')).customers;
  customerRoles = (await import('../db/customer-roles.js')).customerRoles;
  employees = (await import('../db/employees.js')).employees;
  whatsappInbox = (await import('../db/whatsapp-inbox.js')).whatsappInbox;
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
});

beforeEach(async () => {
  recorded = [];
  sendMode = 'success';
  wamidCounter = 0;
  await resetTables();
  owner = await ownerAgent();
  numberId = await setupNumber(owner);
});

describe('operational WhatsApp end-to-end', () => {
  it('registers a broker, requires owner approval, and never grants consent implicitly', async () => {
    const brokerPhone = '250788111111';
    await postWebhook(webhookPayload(brokerPhone, 'REGISTER AS NEW BROKER', 'wamid.reg-1'));

    let list = await owner.get('/api/whatsapp/broker-applications').expect(200);
    expect(list.body.applications).toHaveLength(1);
    const applicationId = list.body.applications[0].id;
    expect(list.body.applications[0].status).toBe('PENDING_APPROVAL');
    expect(list.body.applications[0].registration_step).toBe('awaiting_name');
    expect(sentMessagesTo(brokerPhone).some((entry) => String(entry.body?.text?.body || '').includes('full name'))).toBe(true);

    const steps: Array<[string, string]> = [
      ['Broker One', 'wamid.reg-2'],
      ['Kigali', 'wamid.reg-3'],
      ['Sedans, SUVs', 'wamid.reg-4'],
      ['BYD, Tesla', 'wamid.reg-5'],
      ['SKIP', 'wamid.reg-6'],
    ];
    for (const [text, id] of steps) await postWebhook(webhookPayload(brokerPhone, text, id));

    list = await owner.get('/api/whatsapp/broker-applications').expect(200);
    const application = list.body.applications.find((row: any) => row.id === applicationId);
    expect(application.status).toBe('PENDING_APPROVAL');
    expect(application.full_name).toBe('Broker One');
    expect(application.location).toBe('Kigali');
    expect(application.vehicle_categories).toBe('Sedans, SUVs');
    expect(application.vehicle_brands).toBe('BYD, Tesla');

    // No customer and therefore no consent before the owner approves.
    expect(await customers.findByWhatsAppPhone(brokerPhone)).toBeNull();

    await owner.patch(`/api/whatsapp/broker-applications/${applicationId}`).send({ action: 'approve' }).expect(200);
    const customer = await customers.findByWhatsAppPhone(brokerPhone);
    expect(customer).toBeTruthy();
    const roles = await customerRoles.listForCustomer(customer.id);
    expect(roles.some((role: any) => role.role === 'BROKER')).toBe(true);

    const consent = await sql.get(
      'SELECT whatsapp_opt_in, whatsapp_opt_out_at FROM customers WHERE id=?',
      [customer.id],
    ) as { whatsapp_opt_in: number | null; whatsapp_opt_out_at: string | null } | null;
    expect(consent?.whatsapp_opt_in ?? 0).toBe(0);
    expect(consent?.whatsapp_opt_out_at).toBeNull();
  });

  it('sends free-form text inside the 24-hour window and settles a delivery receipt', async () => {
    const broker = await createBroker('Window Broker', '+250788222222', { windowOpen: true });
    const requestId = await createOpenRequest(owner, numberId, broker.id);

    recorded = [];
    const sent = await owner.post(`/api/vehicle-requests/${requestId}/send`).send({ confirm: true }).expect(201);
    expect(sent.body.results[0].status).toBe('SENT');

    const messages = sentMessagesTo('+250788222222');
    expect(messages).toHaveLength(1);
    expect(messages[0].body.type).toBe('text');
    expect(messages[0].body.text.body).toContain('BYD Dolphin');

    const [distribution] = await distributions(owner, requestId);
    expect(distribution.status).toBe('SENT');
    expect(distribution.wamid).toMatch(/^wamid\.mock-/);

    await postWebhook(statusPayload(distribution.wamid, 'delivered'));
    const [updated] = await distributions(owner, requestId);
    expect(updated.status).toBe('DELIVERED');
    expect(updated.deliveredAt).toBeTruthy();
  });

  it('syncs an approved Meta template and uses it outside the 24-hour window', async () => {
    await owner.post('/api/whatsapp/templates/sync').send({ wabaId: WABA_ID }).expect(200);
    const templates = await owner.get('/api/whatsapp/templates/approved').expect(200);
    expect(templates.body.templates.some((template: any) => template.name === 'vehicle_request' && template.language === 'en')).toBe(true);

    // No inbound message for this broker, so the service window is closed.
    const broker = await createBroker('Template Broker', '+250788333333', { optIn: true });
    const requestId = await createOpenRequest(owner, numberId, broker.id, {
      whatsappTemplateName: 'vehicle_request',
      whatsappTemplateLanguage: 'en',
      whatsappTemplateParameters: ['VRQ-TEST-1'],
    });

    recorded = [];
    const sent = await owner.post(`/api/vehicle-requests/${requestId}/send`).send({ confirm: true }).expect(201);
    expect(sent.body.results[0].status).toBe('SENT');

    const messages = sentMessagesTo('+250788333333');
    expect(messages).toHaveLength(1);
    expect(messages[0].body.type).toBe('template');
    expect(messages[0].body.template.name).toBe('vehicle_request');
    expect(messages[0].body.template.language.code).toBe('en');
    expect(messages[0].body.template.components[0].parameters[0].text).toBe('VRQ-TEST-1');
  });

  it('requeues a definitive 429 and lets the cron route complete the retry', async () => {
    const broker = await createBroker('Retry Broker', '+250788444444', { windowOpen: true });
    const requestId = await createOpenRequest(owner, numberId, broker.id);

    recorded = [];
    sendMode = '429';
    const sent = await owner.post(`/api/vehicle-requests/${requestId}/send`).send({ confirm: true }).expect(201);
    expect(sent.body.results[0].status).toBe('QUEUED');

    let [distribution] = await distributions(owner, requestId);
    expect(distribution.status).toBe('QUEUED');
    expect(distribution.retryCount).toBe(1);
    expect(distribution.nextRetryAt).toBeTruthy();
    expect(sentMessagesTo('+250788444444')).toHaveLength(1);

    // The backoff is respected until the scheduled time passes.
    await sql.run('UPDATE vehicle_request_distributions SET next_retry_at=? WHERE id=?', [new Date(Date.now() - 1000).toISOString(), distribution.id]);
    sendMode = 'success';
    const cron = await request(app).get('/api/cron/whatsapp-distribution').expect(200);
    expect(cron.body.requeued).toBe(0);

    [distribution] = await distributions(owner, requestId);
    expect(distribution.status).toBe('SENT');
    expect(distribution.wamid).toMatch(/^wamid\.mock-/);
    expect(sentMessagesTo('+250788444444')).toHaveLength(2);
  });

  it('parks a 5xx as AMBIGUOUS, never resends it, and resolves it only on owner action', async () => {
    const broker = await createBroker('Ambiguous Broker', '+250788555555', { windowOpen: true });
    const requestId = await createOpenRequest(owner, numberId, broker.id);

    recorded = [];
    sendMode = '500';
    const sent = await owner.post(`/api/vehicle-requests/${requestId}/send`).send({ confirm: true }).expect(201);
    expect(sent.body.results[0].status).toBe('AMBIGUOUS');

    let [distribution] = await distributions(owner, requestId);
    expect(distribution.status).toBe('AMBIGUOUS');
    expect(distribution.errorMessage).toBeTruthy();
    expect(sentMessagesTo('+250788555555')).toHaveLength(1);

    // A second send must not touch the uncertain row or call Meta again.
    const again = await owner.post(`/api/vehicle-requests/${requestId}/send`).send({ confirm: true }).expect(201);
    expect(again.body.results[0].status).toBe('AMBIGUOUS');
    expect(sentMessagesTo('+250788555555')).toHaveLength(1);

    const ambiguous = await owner.get('/api/vehicle-requests/ambiguous').expect(200);
    expect(ambiguous.body.distributions.some((row: any) => row.id === distribution.id)).toBe(true);

    await owner.post(`/api/vehicle-requests/ambiguous/${distribution.id}/resolve`).send({
      outcome: 'sent',
      wamid: 'wamid.owner-confirmed',
      note: 'Confirmed in the Meta inbox during the controlled test',
    }).expect(200);

    [distribution] = await distributions(owner, requestId);
    expect(distribution.status).toBe('SENT');
    expect(distribution.wamid).toBe('wamid.owner-confirmed');
    expect(sentMessagesTo('+250788555555')).toHaveLength(1);
  });

  it('blocks a broker after STOP and requires an explicit START before sending again', async () => {
    const broker = await createBroker('Consent Broker', '+250788666666', { windowOpen: true });
    const requestId = await createOpenRequest(owner, numberId, broker.id);

    await postWebhook(webhookPayload('250788666666', 'STOP', 'wamid.stop-1'));
    const stopped = await sql.get(
      'SELECT whatsapp_opt_in, whatsapp_opt_out_at FROM customers WHERE id=?',
      [broker.id],
    ) as { whatsapp_opt_in: number; whatsapp_opt_out_at: string | null } | null;
    expect(stopped?.whatsapp_opt_in).toBe(0);
    expect(stopped?.whatsapp_opt_out_at).toBeTruthy();

    recorded = [];
    const blocked = await owner.post(`/api/vehicle-requests/${requestId}/send`).send({ confirm: true }).expect(201);
    expect(blocked.body.results[0].status).toBe('SKIPPED');
    expect(sentMessagesTo('+250788666666')).toHaveLength(0);
    let [distribution] = await distributions(owner, requestId);
    expect(distribution.status).toBe('SKIPPED');
    expect(distribution.skipReason).toContain('opted in');

    await postWebhook(webhookPayload('250788666666', 'START', 'wamid.start-1'));
    const resumed = await sql.get(
      'SELECT whatsapp_opt_in, whatsapp_opt_out_at FROM customers WHERE id=?',
      [broker.id],
    ) as { whatsapp_opt_in: number; whatsapp_opt_out_at: string | null } | null;
    expect(resumed?.whatsapp_opt_in).toBe(1);
    expect(resumed?.whatsapp_opt_out_at).toBeNull();

    recorded = [];
    const sent = await owner.post(`/api/vehicle-requests/${requestId}/send`).send({ confirm: true }).expect(201);
    expect(sent.body.results[0].status).toBe('SENT');
    expect(sentMessagesTo('+250788666666')).toHaveLength(1);
    [distribution] = await distributions(owner, requestId);
    expect(distribution.status).toBe('SENT');
  });
});
