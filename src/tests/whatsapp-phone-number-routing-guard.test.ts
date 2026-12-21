import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { employees } from '../db/employees';
import { customers } from '../db/customers';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';
import { whatsappInbox } from '../db/whatsapp-inbox';
import { whatsappWebhookEvents } from '../db/whatsapp-webhook-events';
import { processWhatsAppWebhookEvent } from '../services/whatsapp-webhook-processor';
import * as whatsappService from '../services/whatsapp';

let app: ReturnType<typeof createApp>;

async function reset() {
  for (const t of [
    'whatsapp_outbound_reconciliation_audit','whatsapp_outbound_intents','whatsapp_webhook_change_results','whatsapp_inbound_reservations','whatsapp_business_app_contacts','whatsapp_webhook_events','whatsapp_inbox_events','whatsapp_manual_sends','whatsapp_messages',
    'whatsapp_conversation_notes','whatsapp_conversations','employee_whatsapp_numbers',
    'customer_consent_events','customer_roles','broker_applications','customers','employees','rate_limits',
  ]) {
    await sql.run(`DELETE FROM ${t}`).catch(() => {});
  }
}

async function process(payload: unknown, key: string) {
  const { event } = await whatsappWebhookEvents.enqueue(key, payload);
  return processWhatsAppWebhookEvent(event.id);
}

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(whatsappService, 'sendText').mockResolvedValue({ messages: [{ id: 'wamid.out' }] } as any);
  vi.spyOn(whatsappService, 'handleStatusUpdates').mockResolvedValue(undefined as any);
  app = createApp();
  await reset();
});

describe('exact phoneNumberId routing guard', () => {
  it('quarantines missing/null/empty/malformed/unknown phoneNumberId with no side effects', async () => {
    const emp = await employees.create({ email: 'guard@example.com', password: 'TestPass123!', fullName: 'Guard Seller', role: 'sales' });
    await employeeWhatsAppNumbers.create({ employeeId: emp.id, phoneNumberId: '100000000501', wabaId: 'waba-guard', displayNumber: '+250788000501' });
    const customer = await customers.create({ name: 'Opt', phone: '+250700000501', whatsapp: '+250700000501', sourceType: 'direct' });
    await sql.run('UPDATE customers SET whatsapp_opt_in=1, whatsapp_opt_out_at=NULL WHERE id=?', [customer.id]);

    const cases = [
      { name: 'missing', metadata: {} },
      { name: 'null', metadata: { phone_number_id: null } },
      { name: 'empty', metadata: { phone_number_id: '' } },
      { name: 'malformed', metadata: { phone_number_id: 'abc-phone-id' } },
      { name: 'unknown', metadata: { phone_number_id: '999999999999999' } },
    ];

    for (const c of cases) {
      const payload = { entry: [{ changes: [{ field: 'messages', value: { metadata: c.metadata, messages: [{ id: `wamid.bad.${c.name}`, from: '250700000501', type: 'text', text: { body: 'STOP' } }] } }] }] };
      const status = await process(payload, `bad-${c.name}`);
      expect(status).toBe('AMBIGUOUS');
    }

    const messages = await whatsappInbox.list({ phone: '+250700000501', limit: 50 });
    expect(messages).toHaveLength(0);
    const row = await sql.get<{ whatsapp_opt_in: number }>('SELECT whatsapp_opt_in FROM customers WHERE id=?', [customer.id]);
    expect(row?.whatsapp_opt_in).toBe(1);
    const apps = await sql.all('SELECT id FROM broker_applications');
    expect(apps).toHaveLength(0);
    const convos = await sql.all('SELECT id FROM whatsapp_conversations');
    expect(convos).toHaveLength(0);
  });

  it('blocks STOP/START and broker keywords when phoneNumberId is missing', async () => {
    const emp = await employees.create({ email: 'guard2@example.com', password: 'TestPass123!', fullName: 'Guard Seller 2', role: 'sales' });
    await employeeWhatsAppNumbers.create({ employeeId: emp.id, phoneNumberId: '100000000502', wabaId: 'waba-guard2', displayNumber: '+250788000502' });
    const customer = await customers.create({ name: 'Opt2', phone: '+250700000502', whatsapp: '+250700000502', sourceType: 'direct' });
    await sql.run('UPDATE customers SET whatsapp_opt_in=1, whatsapp_opt_out_at=NULL WHERE id=?', [customer.id]);

    for (const body of ['STOP', 'START', 'REGISTER AS NEW BROKER']) {
      await process({ entry: [{ changes: [{ field: 'messages', value: { metadata: {}, messages: [{ id: `wamid.kw.${body}`, from: '250700000502', type: 'text', text: { body } }] } }] }] }, `kw-${body}`);
    }
    const row = await sql.get<{ whatsapp_opt_in: number }>('SELECT whatsapp_opt_in FROM customers WHERE id=?', [customer.id]);
    expect(row?.whatsapp_opt_in).toBe(1);
    expect(await sql.all('SELECT id FROM broker_applications')).toHaveLength(0);
    expect(await whatsappInbox.list({ phone: '+250700000502', limit: 20 })).toHaveLength(0);
  });

  it('does not mutate valid message/conversation when duplicate WAMID arrives with missing or mismatched phoneNumberId', async () => {
    const empA = await employees.create({ email: 'a-guard@example.com', password: 'TestPass123!', fullName: 'A', role: 'sales' });
    const empB = await employees.create({ email: 'b-guard@example.com', password: 'TestPass123!', fullName: 'B', role: 'sales' });
    await employeeWhatsAppNumbers.create({ employeeId: empA.id, phoneNumberId: '100000000601', wabaId: 'waba-a', displayNumber: '+250788000601' });
    await employeeWhatsAppNumbers.create({ employeeId: empB.id, phoneNumberId: '100000000602', wabaId: 'waba-b', displayNumber: '+250788000602' });

    const validPayload = { entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '100000000601' }, messages: [{ id: 'wamid.dup.valid', from: '250700000601', type: 'text', text: { body: 'hello' } }] } }] }] };
    expect(await process(validPayload, 'dup-valid')).toBe('COMPLETED');

    const missing = { entry: [{ changes: [{ field: 'messages', value: { metadata: {}, messages: [{ id: 'wamid.dup.valid', from: '250700000601', type: 'text', text: { body: 'hello' } }] } }] }] };
    const mismatch = { entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '100000000602' }, messages: [{ id: 'wamid.dup.valid', from: '250700000601', type: 'text', text: { body: 'hello' } }] } }] }] };
    expect(await process(missing, 'dup-missing')).toBe('AMBIGUOUS');
    // Conflicting phoneNumberId for an existing WAMID is quarantined (no mutation, ambiguous for review).
    expect(await process(mismatch, 'dup-mismatch')).toBe('AMBIGUOUS');

    const msgs = await whatsappInbox.list({ phone: '+250700000601', limit: 20 });
    const inbound = msgs.filter((m) => m.wamid === 'wamid.dup.valid' && m.direction === 'inbound');
    expect(inbound).toHaveLength(1);
    expect(inbound[0].phoneNumberId).toBe('100000000601');
    const convos = await sql.all<{ phone_number_id: string | null }>('SELECT phone_number_id FROM whatsapp_conversations');
    expect(convos.every((c) => c.phone_number_id === '100000000601')).toBe(true);
  });

  it('does not process media message without valid phoneNumberId (no inbox row, no download)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const status = await process({ entry: [{ changes: [{ field: 'messages', value: { metadata: {}, messages: [{ id: 'wamid.media.nopid', from: '250700000777', type: 'image', image: { id: 'media-1', mime_type: 'image/jpeg' } }] } }] }] }, 'media-nopid');
    expect(status).toBe('AMBIGUOUS');
    expect(await whatsappInbox.list({ phone: '+250700000777', limit: 10 })).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('direct handler parity: missing/unknown phoneNumberId produces no side effects and returns error code', async () => {
    const emp = await employees.create({ email: 'direct@example.com', password: 'TestPass123!', fullName: 'Direct', role: 'sales' });
    await employeeWhatsAppNumbers.create({ employeeId: emp.id, phoneNumberId: '100000000701', wabaId: 'waba-direct', displayNumber: '+250788000701' });
    const intercept = vi.fn(async () => null);
    const replyFn = vi.fn(async () => 'reply');
    const tokenFn = vi.fn(async () => 'token');

    const missing = await whatsappService.handleWebhook({ entry: [{ changes: [{ field: 'messages', value: { metadata: {}, messages: [{ id: 'wamid.direct.missing', from: '250700000701', type: 'text', text: { body: 'STOP' } }] } }] }] }, replyFn, intercept, tokenFn);
    expect(missing[0].error).toBe('INVALID_WEBHOOK_PHONE_NUMBER_ID');
    const unknown = await whatsappService.handleWebhook({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '999999999999998' }, messages: [{ id: 'wamid.direct.unknown', from: '250700000701', type: 'text', text: { body: 'REGISTER AS NEW BROKER' } }] } }] }] }, replyFn, intercept, tokenFn);
    expect(unknown[0].error).toBe('UNREGISTERED_WEBHOOK_PHONE_NUMBER_ID');

    expect(intercept).not.toHaveBeenCalled();
    expect(replyFn).not.toHaveBeenCalled();
    expect(tokenFn).not.toHaveBeenCalled();
  });

  it('valid single/multi-number routing remains unchanged and exact', async () => {
    const empA = await employees.create({ email: 'ra@example.com', password: 'TestPass123!', fullName: 'A', role: 'sales' });
    const empB = await employees.create({ email: 'rb@example.com', password: 'TestPass123!', fullName: 'B', role: 'sales' });
    await employeeWhatsAppNumbers.create({ employeeId: empA.id, phoneNumberId: '100000000801', wabaId: 'waba-a', displayNumber: '+250788000801' });
    await employeeWhatsAppNumbers.create({ employeeId: empB.id, phoneNumberId: '100000000802', wabaId: 'waba-b', displayNumber: '+250788000802' });

    expect(await process({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '100000000801' }, messages: [{ id: 'wamid.ok.a', from: '250700000801', type: 'text', text: { body: 'hi a' } }] } }] }] }, 'ok-a')).toBe('COMPLETED');
    expect(await process({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '100000000802' }, messages: [{ id: 'wamid.ok.b', from: '250700000802', type: 'text', text: { body: 'hi b' } }] } }] }] }, 'ok-b')).toBe('COMPLETED');

    const a = await whatsappInbox.list({ phoneNumberId: '100000000801', limit: 10 });
    const b = await whatsappInbox.list({ phoneNumberId: '100000000802', limit: 10 });
    expect(a.some((m) => m.wamid === 'wamid.ok.a')).toBe(true);
    expect(a.some((m) => m.wamid === 'wamid.ok.b')).toBe(false);
    expect(b.some((m) => m.wamid === 'wamid.ok.b')).toBe(true);
  });
});