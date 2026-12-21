import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import request from 'supertest';

const testGlobals = vi.hoisted(() => {
  const previous = { WA_ACCESS_TOKEN: process.env.WA_ACCESS_TOKEN, WA_API_VERSION: process.env.WA_API_VERSION };
  process.env.WA_ACCESS_TOKEN = 'test-meta-token';
  process.env.WA_API_VERSION = 'v26.0';
  return { fetchMock: vi.fn(), previous };
});

import { createApp } from '../app';
import { sql } from '../db/connection';
import { customers } from '../db/customers';
import { employees } from '../db/employees';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';
import { whatsappInbox } from '../db/whatsapp-inbox';
import { whatsappWebhookEvents } from '../db/whatsapp-webhook-events';

let app: ReturnType<typeof createApp>;

afterEach(() => vi.unstubAllGlobals());
afterAll(() => {
  const previous = testGlobals.previous as { WA_ACCESS_TOKEN?: string; WA_API_VERSION?: string };
  for (const key of ['WA_ACCESS_TOKEN', 'WA_API_VERSION'] as const) {
    const value = previous[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function reset() {
  for (const table of ['whatsapp_outbound_reconciliation_audit', 'whatsapp_outbound_intents', 'whatsapp_webhook_change_results', 'whatsapp_inbound_reservations', 'whatsapp_webhook_events', 'whatsapp_manual_sends', 'whatsapp_messages', 'whatsapp_conversation_notes', 'whatsapp_conversations', 'customer_consent_events', 'customer_roles', 'employee_whatsapp_numbers', 'customers', 'employees', 'rate_limits']) {
    await sql.run(`DELETE FROM ${table}`).catch(() => {});
  }
}

beforeEach(async () => {
  app = createApp();
  testGlobals.fetchMock.mockReset().mockResolvedValue(new Response(JSON.stringify({ messages: [{ id: 'wamid.stop-reply' }] }), { status: 200, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', testGlobals.fetchMock);
  await reset();
});

describe('durable WhatsApp webhook inbox', () => {
  it('deduplicates the same Meta payload before processing it twice', async () => {
    const employee = await employees.create({ email: 'stop@example.com', password: 'TestPass123!', fullName: 'Stop Seller', role: 'sales' });
    await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: '100000000111', wabaId: 'waba-stop', displayNumber: '+250788000111' });
    const customer = await customers.create({ name: 'STOP Customer', phone: '+250700000111', whatsapp: '+250700000111', sourceType: 'direct' });
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: '100000000111' },
        messages: [{ id: 'wamid.inbound-stop-1', from: '250700000111', type: 'text', text: { body: 'STOP' } }],
      } }] }],
    };

    await request(app).post('/api/whatsapp/webhook').send(payload).expect(200);
    await request(app).post('/api/whatsapp/webhook').send(payload).expect(200);

    const updated = await sql.get<{ whatsapp_opt_in: number; whatsapp_opt_out_at: string | null }>('SELECT whatsapp_opt_in, whatsapp_opt_out_at FROM customers WHERE id=?', [customer.id]);
    expect(updated?.whatsapp_opt_in).toBe(0);
    expect(updated?.whatsapp_opt_out_at).toBeTruthy();
    expect(testGlobals.fetchMock).not.toHaveBeenCalled();
    const messages = await whatsappInbox.list({ phone: '+250700000111', limit: 20 });
    expect(messages.filter((m) => m.wamid === 'wamid.inbound-stop-1')).toHaveLength(1);
    expect(messages.filter((m) => m.wamid === 'wamid.stop-reply')).toHaveLength(0);
    const events = await sql.all<{ status: string }>('SELECT status FROM whatsapp_webhook_events');
    expect(events).toHaveLength(1);
    expect(events[0].status).toBe('COMPLETED');
  });

  it('parks an expired processing lease as AMBIGUOUS instead of replaying a possible reply', async () => {
    const { event } = await whatsappWebhookEvents.enqueue('test-expired-event', { entry: [] });
    expect(await whatsappWebhookEvents.claim(event.id, 'dead-worker', 1000)).toBe(true);
    await sql.run('UPDATE whatsapp_webhook_events SET lease_expires_at=? WHERE id=?', [new Date(Date.now() - 1000).toISOString(), event.id]);
    expect(await whatsappWebhookEvents.recoverStale()).toBe(1);
    expect((await whatsappWebhookEvents.get(event.id))?.status).toBe('AMBIGUOUS');
    expect((await whatsappWebhookEvents.queued())).toHaveLength(0);
  });

  it('only permits an owner-reviewed ambiguous event to be closed, without replaying it', async () => {
    const { event } = await whatsappWebhookEvents.enqueue('test-review-event', { entry: [] });
    await sql.run("UPDATE whatsapp_webhook_events SET status='AMBIGUOUS', error_message='uncertain reply' WHERE id=?", [event.id]);
    expect(await whatsappWebhookEvents.markReviewed(event.id, 'Checked inbox and handled manually')).toBe(true);
    expect((await whatsappWebhookEvents.get(event.id))?.status).toBe('COMPLETED');
    expect(await whatsappWebhookEvents.markReviewed(event.id, 'second review')).toBe(false);
  });
});
