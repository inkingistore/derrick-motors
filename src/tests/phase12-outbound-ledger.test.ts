import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';

import { createApp } from '../app';
import { sql } from '../db/connection';
import { customers } from '../db/customers';
import { employees } from '../db/employees';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';
import { whatsappConversations } from '../db/whatsapp-conversations';
import { whatsappInbox } from '../db/whatsapp-inbox';
import { whatsappInboundReservations } from '../db/whatsapp-inbound-reservations';
import { whatsappWebhookChangeResults } from '../db/whatsapp-webhook-change-results';
import { whatsappOutboundIntents } from '../db/whatsapp-outbound-intents';
import { processWhatsAppWebhookEvent } from '../services/whatsapp-webhook-processor';
import { whatsappWebhookEvents } from '../db/whatsapp-webhook-events';
import { sendOutbound } from '../services/whatsapp-outbound';
import * as whatsappService from '../services/whatsapp';

let app: ReturnType<typeof createApp>;
const originalFetch = globalThis.fetch;
let fetchMock: ReturnType<typeof vi.fn>;

function mockMetaSendOk(id = 'wamid-test') {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ messages: [{ id }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
}
function mockMetaSendError(status: number, message: string) {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message } }), { status, headers: { 'Content-Type': 'application/json' } }));
}
function mockMetaSendNetworkError(message = 'network down') {
  fetchMock.mockRejectedValueOnce(new Error(message));
}
function mockMetaSendTimeout() {
  const err = new Error('aborted');
  (err as any).name = 'AbortError';
  fetchMock.mockRejectedValueOnce(err);
}

async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

async function reset() {
  for (const table of [
    'whatsapp_outbound_reconciliation_audit',
    'whatsapp_outbound_intents',
    'whatsapp_webhook_change_results',
    'whatsapp_inbound_reservations',
    'whatsapp_webhook_events',
    'whatsapp_manual_sends',
    'whatsapp_messages',
    'whatsapp_conversation_notes',
    'whatsapp_conversations',
    'vehicle_request_distributions',
    'vehicle_request_brokers',
    'vehicle_requests',
    'customer_consent_events',
    'customer_roles',
    'employee_whatsapp_numbers',
    'customers',
    'employees',
    'rate_limits',
  ]) {
    await sql.run(`DELETE FROM ${table}`).catch(() => {});
  }
}

beforeEach(async () => {
  process.env.WA_ACCESS_TOKEN = 'test-meta-token';
  fetchMock = vi.fn();
  globalThis.fetch = fetchMock as any;
  app = createApp();
  await reset();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('Phase 1.2 inbound reservation safety', () => {
  it('allows only one reservation insert for the same WAMID (concurrent duplicate race)', async () => {
    const employee = await employees.create({ email: 'race@example.com', password: 'TestPass123!', fullName: 'Race Seller', role: 'sales' });
    await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: '11111111111', wabaId: 'waba-race', displayNumber: '+250788000111' });
    const e1 = await whatsappWebhookEvents.enqueue('race-evt-1', { entry: [] });
    const e2 = await whatsappWebhookEvents.enqueue('race-evt-2', { entry: [] });

    const [a, b] = await Promise.all([
      whatsappInboundReservations.reserve({ wamid: 'wamid-race-1', webhookEventId: e1.event.id, entryIndex: 0, changeIndex: 0, messageIndex: 0, phoneNumberId: '11111111111', employeeId: employee.id, customerPhone: '+250700000001', ownerWorkerId: 'worker-a' }),
      whatsappInboundReservations.reserve({ wamid: 'wamid-race-1', webhookEventId: e2.event.id, entryIndex: 0, changeIndex: 0, messageIndex: 0, phoneNumberId: '11111111111', employeeId: employee.id, customerPhone: '+250700000001', ownerWorkerId: 'worker-b' }),
    ]);

    const insertedCount = [a, b].filter((r) => r.inserted).length;
    expect(insertedCount).toBe(1);
    expect(a.reservation.wamid).toBe('wamid-race-1');
    expect(b.reservation.wamid).toBe('wamid-race-1');
    const row = await sql.get<{ c: number }>('SELECT COUNT(*) as c FROM whatsapp_inbound_reservations WHERE wamid=?', ['wamid-race-1']);
    expect(Number(row?.c || 0)).toBe(1);
  });

  it('marks conflicting phoneNumberId for the same WAMID as AMBIGUOUS and does not create side effects', async () => {
    const employeeA = await employees.create({ email: 'a-conflict@example.com', password: 'TestPass123!', fullName: 'A', role: 'sales' });
    const employeeB = await employees.create({ email: 'b-conflict@example.com', password: 'TestPass123!', fullName: 'B', role: 'sales' });
    await employeeWhatsAppNumbers.create({ employeeId: employeeA.id, phoneNumberId: '11111111111', wabaId: 'waba-a', displayNumber: '+250788000111' });
    await employeeWhatsAppNumbers.create({ employeeId: employeeB.id, phoneNumberId: '22222222222', wabaId: 'waba-b', displayNumber: '+250788000222' });

    // First delivery establishes reservation under number A.
    const firstPayload = {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: '11111111111' },
        messages: [{ id: 'wamid-conflict-1', from: '250700000010', type: 'text', text: { body: 'Hello' } }],
      } }] }],
    };
    const { event: firstEvent } = await whatsappWebhookEvents.enqueue('evt-conflict-first', firstPayload);
    await processWhatsAppWebhookEvent(firstEvent.id);

    const inboxAfterFirst = await whatsappInbox.list({ phone: '+250700000010', limit: 20 });
    expect(inboxAfterFirst.filter((m) => m.wamid === 'wamid-conflict-1')).toHaveLength(1);

    // Conflicting replay with same WAMID but different phone number must not create side effects.
    const conflictPayload = {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: '22222222222' },
        messages: [{ id: 'wamid-conflict-1', from: '250700000010', type: 'text', text: { body: 'Hello again' } }],
      } }] }],
    };
    const { event: conflictEvent } = await whatsappWebhookEvents.enqueue('evt-conflict-second', conflictPayload);
    const status = await processWhatsAppWebhookEvent(conflictEvent.id);
    expect(status).toBe('AMBIGUOUS');

    const inboxAfterConflict = await whatsappInbox.list({ phone: '+250700000010', limit: 50 });
    expect(inboxAfterConflict.filter((m) => m.wamid === 'wamid-conflict-1')).toHaveLength(1);
    const reservation = await whatsappInboundReservations.getByWamid('wamid-conflict-1');
    expect(reservation?.phoneNumberId).toBe('11111111111');
    const results = await whatsappWebhookChangeResults.listForEvent(conflictEvent.id);
    expect(results.some((r) => r.status === 'AMBIGUOUS' && r.reasonCode === 'CONFLICTING_WAMID_PHONE_NUMBER_ID')).toBe(true);
  });
});

describe('Phase 1.2 mixed webhook changes and outbound safety', () => {
  it('quarantines invalid phone_number_id change but processes valid registered change in the same webhook', async () => {
    const employee = await employees.create({ email: 'mixed@example.com', password: 'TestPass123!', fullName: 'Mixed Seller', role: 'sales' });
    await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: '33333333333', wabaId: 'waba-mixed', displayNumber: '+250788000333' });
    await customers.create({ name: 'Valid Customer', phone: '+250700000088', whatsapp: '+250700000088', sourceType: 'direct' });

    const payload = {
      object: 'whatsapp_business_account',
      entry: [{
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: 'not-a-phone-id' },
              messages: [{ id: 'wamid-invalid-change', from: '250700000099', type: 'text', text: { body: 'should be quarantined' } }],
            },
          },
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: '33333333333' },
              messages: [{ id: 'wamid-valid-change', from: '250700000088', type: 'text', text: { body: 'STOP' } }],
            },
          },
        ],
      }],
    };

    const { event } = await whatsappWebhookEvents.enqueue('evt-mixed-valid-invalid', payload);
    const status = await processWhatsAppWebhookEvent(event.id);
    expect(status).toBe('AMBIGUOUS'); // invalid change quarantined => event not clean

    // Invalid change: no inbox side effect.
    const invalidMsgs = await whatsappInbox.list({ phone: '+250700000099', limit: 20 });
    expect(invalidMsgs.find((m) => m.wamid === 'wamid-invalid-change')).toBeFalsy();

    // Valid STOP change: processed normally.
    const validMsgs = await whatsappInbox.list({ phone: '+250700000088', limit: 20 });
    expect(validMsgs.filter((m) => m.wamid === 'wamid-valid-change')).toHaveLength(1);
    const customer = await sql.get<{ whatsapp_opt_out_at: string | null }>('SELECT whatsapp_opt_out_at FROM customers WHERE phone=?', ['+250700000088']);
    expect(customer?.whatsapp_opt_out_at).toBeTruthy();

    const results = await whatsappWebhookChangeResults.listForEvent(event.id);
    expect(results.some((r) => r.reasonCode === 'INVALID_WEBHOOK_PHONE_NUMBER_ID' && r.status === 'AMBIGUOUS')).toBe(true);
    expect(results.some((r) => r.wamid === 'wamid-valid-change' && r.status === 'COMPLETED')).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('records definite pre-handoff 429 as FAILED and allows only a new idempotency key retry', async () => {
    mockMetaSendError(429, 'Rate limit hit');
    await expect(sendOutbound({
      idempotencyKey: 'outbound-429-1',
      sourceKind: 'manual_text',
      sourceRef: 'conv-1',
      phoneNumberId: '12345678901',
      toPhone: '+250700000001',
      kind: 'text',
      payload: { type: 'text', text: { body: 'hi' } },
    })).rejects.toMatchObject({ preHandoff: true, status: 429 });

    const intent = await whatsappOutboundIntents.getByIdempotencyKey('outbound-429-1');
    expect(intent?.status).toBe('FAILED');
    expect(intent?.lastErrorCode).toContain('Rate limit');

    // Same key must not auto-send/retry.
    mockMetaSendOk('wamid-should-not-send');
    const deduped = await sendOutbound({
      idempotencyKey: 'outbound-429-1',
      sourceKind: 'manual_text',
      sourceRef: 'conv-1',
      phoneNumberId: '12345678901',
      toPhone: '+250700000001',
      kind: 'text',
      payload: { type: 'text', text: { body: 'hi' } },
    });
    expect(deduped.deduped).toBe(true);
    expect(deduped.sent).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // New idempotency key represents explicit retry.
    mockMetaSendOk('wamid-retry-ok');
    const retry = await sendOutbound({
      idempotencyKey: 'outbound-429-1:retry',
      sourceKind: 'manual_text',
      sourceRef: 'conv-1',
      phoneNumberId: '12345678901',
      toPhone: '+250700000001',
      kind: 'text',
      payload: { type: 'text', text: { body: 'hi' } },
    });
    expect(retry.sent).toBe(true);
    expect(retry.intent.status).toBe('SENT');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps uncertain handoff AMBIGUOUS and never auto-retries; stale SENDING becomes AMBIGUOUS', async () => {
    mockMetaSendTimeout();
    const result = await sendOutbound({
      idempotencyKey: 'outbound-timeout-1',
      sourceKind: 'manual_text',
      sourceRef: 'conv-2',
      phoneNumberId: '12345678901',
      toPhone: '+250700000002',
      kind: 'text',
      payload: { type: 'text', text: { body: 'hello' } },
    });
    expect(result.sent).toBe(false);
    expect(result.ambiguous).toBe(true);
    expect(result.intent.status).toBe('AMBIGUOUS');
    expect(result.errorMessage).toContain('timed out');

    // Same key must not auto-retry.
    mockMetaSendOk('wamid-must-not-send');
    const second = await sendOutbound({
      idempotencyKey: 'outbound-timeout-1',
      sourceKind: 'manual_text',
      sourceRef: 'conv-2',
      phoneNumberId: '12345678901',
      toPhone: '+250700000002',
      kind: 'text',
      payload: { type: 'text', text: { body: 'hello' } },
    });
    expect(second.deduped).toBe(true);
    expect(second.ambiguous).toBe(true);
    expect(second.sent).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Crash/fault window: SENDING left stale is recovered to AMBIGUOUS (no auto replay).
    await sql.run(`INSERT INTO whatsapp_outbound_intents (idempotency_key,source_kind,source_ref,phone_number_id,to_phone,message_kind,payload_hash,payload_json,status,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      ['outbound-stale-1', 'manual_text', 'conv-3', '12345678901', '+250700000003', 'text', 'h', '{}', 'SENDING', new Date(Date.now() - 10 * 60 * 1000).toISOString()]);
    const recovered = await whatsappOutboundIntents.recoverStale(120000);
    expect(recovered).toBe(1);
    const stale = await whatsappOutboundIntents.getByIdempotencyKey('outbound-stale-1');
    expect(stale?.status).toBe('AMBIGUOUS');
    expect(stale?.ownerReviewStatus).toBe('needs_review');

    mockMetaSendOk('wamid-stale-must-not-send');
    const staleAttempt = await sendOutbound({
      idempotencyKey: 'outbound-stale-1',
      sourceKind: 'manual_text',
      sourceRef: 'conv-3',
      phoneNumberId: '12345678901',
      toPhone: '+250700000003',
      kind: 'text',
      payload: { type: 'text', text: { body: 'hello' } },
    });
    expect(staleAttempt.ambiguous).toBe(true);
    expect(staleAttempt.sent).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('requires owner review/reconciliation for ambiguous outbound and only allows retry approval on FAILED intents', async () => {
    const owner = await ownerAgent();
    mockMetaSendTimeout();
    await sendOutbound({
      idempotencyKey: 'outbound-owner-ambiguous',
      sourceKind: 'manual_text',
      sourceRef: 'conv-4',
      phoneNumberId: '12345678901',
      toPhone: '+250700000004',
      kind: 'text',
      payload: { type: 'text', text: { body: 'hello' } },
    });
    const ambiguous = await whatsappOutboundIntents.getByIdempotencyKey('outbound-owner-ambiguous');
    expect(ambiguous?.status).toBe('AMBIGUOUS');

    const list = await owner.get('/api/whatsapp/outbound-intents').expect(200);
    expect(list.body.intents.some((i: any) => i.id === ambiguous?.id)).toBe(true);

    // Cannot approve retry on ambiguous/unknown handoff.
    await owner.post(`/api/whatsapp/outbound-intents/${ambiguous?.id}/reconcile`).send({ action: 'approve_retry', reason: 'try again' }).expect(409);
    await owner.post(`/api/whatsapp/outbound-intents/${ambiguous?.id}/reconcile`).send({ action: 'confirm_sent', reason: 'checked Meta', providerMessageId: 'wamid-owner-confirmed' }).expect(200);
    const confirmed = await whatsappOutboundIntents.getById(ambiguous!.id);
    expect(confirmed?.status).toBe('SENT');
    expect(confirmed?.ownerReviewStatus).toBe('confirmed_sent');

    // FAILED intent can be approved for retry (new intent only).
    mockMetaSendError(400, 'Invalid recipient');
    await expect(sendOutbound({
      idempotencyKey: 'outbound-owner-failed',
      sourceKind: 'manual_text',
      sourceRef: 'conv-5',
      phoneNumberId: '12345678901',
      toPhone: '+250700000005',
      kind: 'text',
      payload: { type: 'text', text: { body: 'hello' } },
    })).rejects.toMatchObject({ preHandoff: true });
    const failed = await whatsappOutboundIntents.getByIdempotencyKey('outbound-owner-failed');
    expect(failed?.status).toBe('FAILED');
    await owner.post(`/api/whatsapp/outbound-intents/${failed?.id}/reconcile`).send({ action: 'approve_retry', reason: 'safe pre-handoff failure; send new intent' }).expect(200);
    const approved = await whatsappOutboundIntents.getById(failed!.id);
    expect(approved?.ownerReviewStatus).toBe('retry_approved');
  });
});

describe('Phase 1.2 outbound entry-point coverage', () => {
  it('routes all identified outbound send entry points through sendOutbound (no direct transport bypass)', () => {
    const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');
    const processor = read('src/services/whatsapp-webhook-processor.ts');
    const whatsappServiceSrc = read('src/services/whatsapp.ts');
    const routes = read('src/routes/whatsapp.ts');
    const distribution = read('src/services/vehicle-request-distribution.ts');
    const outbound = read('src/services/whatsapp-outbound.ts');

    // Inbound AI auto-reply path uses outbound ledger.
    expect(whatsappServiceSrc).toContain("sourceKind: 'inbound_ai_reply'");
    expect(whatsappServiceSrc).toContain('await sendOutbound({');

    // Manual text/template reply and manual media routes use outbound ledger.
    expect(routes).toContain("sourceKind: input.outbound.sourceKind"); // text/template manual reply route
    expect(routes).toContain("sourceKind: 'manual_media'");
    expect((routes.match(/await sendOutbound\(/g) || []).length).toBeGreaterThanOrEqual(2);

    // Vehicle distribution uses outbound ledger for both template and text.
    expect(distribution).toContain("sourceKind: 'vehicle_distribution_template'");
    expect(distribution).toContain("sourceKind: 'vehicle_distribution_text'");
    expect((distribution.match(/await sendOutbound\(/g) || []).length).toBeGreaterThanOrEqual(2);

    // Only the outbound ledger owns the low-level transport (private function in same module).
    expect(outbound).toContain('async function postWhatsAppMessage(');
    expect(outbound).not.toContain('export async function postWhatsAppMessage');
    expect(outbound).toContain('postWhatsAppMessage(senderId, metaPayload, token)');

    // whatsapp.ts must not export/send direct transport.
    expect(whatsappServiceSrc).not.toContain('export async function postWhatsAppMessage');
    expect(whatsappServiceSrc).toContain("WHATSAPP_DIRECT_SEND_DISABLED");
    expect(whatsappServiceSrc).toContain("use sendOutbound (outbound ledger) instead of sendText");
    expect(whatsappServiceSrc).toContain("use sendOutbound (outbound ledger) instead of sendTemplate");
    expect(whatsappServiceSrc).toContain("use sendOutbound (outbound ledger) instead of sendMedia");

    // Processor does not send outbound messages directly.
    expect(processor).not.toContain('postWhatsAppMessage(');
    expect(processor).not.toContain('sendOutbound(');
    expect(processor).not.toContain('sendText(');
    expect(processor).not.toContain('sendTemplate(');
  });
});
