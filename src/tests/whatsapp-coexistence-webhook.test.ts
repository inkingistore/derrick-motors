import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../app';
import { sql } from '../db/connection';
import { employeeWhatsAppNumbers, isNumberReadyForCloudApi, whatsappNumberMissingSteps } from '../db/employee-whatsapp-numbers';
import { whatsappBusinessAppContacts } from '../db/whatsapp-business-app-contacts';
import { whatsappInbox } from '../db/whatsapp-inbox';
import { whatsappWebhookEvents } from '../db/whatsapp-webhook-events';
import { processWhatsAppWebhookEvent } from '../services/whatsapp-webhook-processor';
import * as whatsappService from '../services/whatsapp';

async function reset() {
  for (const table of [
    'whatsapp_inbound_reservations',
    'whatsapp_webhook_change_results',
    'whatsapp_outbound_intents',
    'whatsapp_outbound_reconciliation_audit',
    'whatsapp_inbox_events',
    'whatsapp_webhook_events',
    'whatsapp_business_app_contacts',
    'whatsapp_manual_sends',
    'whatsapp_messages',
    'whatsapp_conversation_notes',
    'whatsapp_conversations',
    'employee_whatsapp_numbers',
    'customers',
    'rate_limits',
  ]) {
    await sql.run(`DELETE FROM ${table}`).catch(() => {});
  }
}

async function coexistenceNumber(phoneNumberId: string, wabaId: string) {
  const created = await employeeWhatsAppNumbers.create({
    employeeId: null,
    phoneNumberId,
    wabaId,
    displayNumber: '+250788894441',
  });
  if (!created) throw new Error('Failed to create test number');
  await employeeWhatsAppNumbers.markCoexistencePending(created.id);
  const active = await employeeWhatsAppNumbers.markCoexistenceActive(created.id);
  if (!active) throw new Error('Failed to activate test number');
  return active;
}

function echoPayload(phoneNumberId: string, wamid: string, time: number) {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: '999888777666555',
      time,
      changes: [{
        field: 'smb_message_echoes',
        value: {
          metadata: { phone_number_id: phoneNumberId, display_phone_number: '+250788894441' },
          contacts: [{ user_id: 'BSUID-1', wa_id: '250700000111' }],
          message_echoes: [{ id: wamid, to: '250700000111', to_user_id: 'BSUID-1', type: 'text', text: { body: 'sent from WhatsApp Business App' } }],
        },
      }],
    }],
  };
}

async function process(payload: unknown, key: string) {
  const { event } = await whatsappWebhookEvents.enqueue(key, payload);
  return processWhatsAppWebhookEvent(event.id);
}

describe('coexistence webhook groundwork', () => {
  beforeEach(async () => {
    createApp();
    vi.restoreAllMocks();
    vi.spyOn(whatsappService, 'handleStatusUpdates').mockResolvedValue(undefined as any);
    vi.spyOn(whatsappService, 'handleWebhook').mockResolvedValue([]);
    await reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('persists Business App echoes with exact provenance and never runs AI', async () => {
    const number = await coexistenceNumber('111222333444555', '999888777666555');
    const other = await coexistenceNumber('222333444555666', '888777666555444');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    expect(await process(echoPayload(number.phoneNumberId, 'wamid.echo.1', 1710000001), 'coex-echo-1')).toBe('COMPLETED');

    const messages = await whatsappInbox.list({ phoneNumberId: number.phoneNumberId, limit: 20 });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      wamid: 'wamid.echo.1',
      phone: '250700000111',
      direction: 'outbound',
      waChannel: 'business_app',
      conversationId: expect.any(Number),
    });
    expect(await whatsappInbox.list({ phoneNumberId: other.phoneNumberId, limit: 20 })).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
    const handled = vi.mocked(whatsappService.handleWebhook).mock.calls[0][0] as any;
    expect(JSON.stringify(handled)).not.toContain('smb_message_echoes');
  });

  it('deduplicates duplicate history/echo WAMIDs across webhook events', async () => {
    const number = await coexistenceNumber('111222333444555', '999888777666555');
    const history = {
      object: 'whatsapp_business_account',
      entry: [{
        id: '999888777666555',
        changes: [{
          field: 'history',
          value: {
            metadata: { phone_number_id: number.phoneNumberId, display_phone_number: '+250788894441' },
            history: [{ metadata: { progress: 100 }, threads: [{ id: '250700000111', messages: [
              { id: 'wamid.history.duplicate', from: '250700000111', timestamp: '1710000002', type: 'text', text: { body: 'historical reply' } },
            ] }] }],
          },
        }],
      }],
    };

    await process(history, 'coex-history-a');
    await process(echoPayload(number.phoneNumberId, 'wamid.echo.duplicate', 1710000003), 'coex-echo-a');
    await process({
      ...history,
      entry: [{ ...(history.entry as any[])[0], time: 1710000004 }],
    }, 'coex-history-b');

    const messages = await whatsappInbox.list({ phoneNumberId: number.phoneNumberId, limit: 20 });
    const wamids = messages.map((message) => message.wamid).sort();
    expect(wamids).toEqual(['wamid.echo.duplicate', 'wamid.history.duplicate']);
    expect(messages.find((message) => message.wamid === 'wamid.history.duplicate')?.waChannel).toBe('history');
  });

  it('resolves history senders through the contact map without guessing numbers', async () => {
    const number = await coexistenceNumber('111222333444555', '999888777666555');
    await process({
      object: 'whatsapp_business_account',
      entry: [{
        id: '999888777666555',
        changes: [{
          field: 'smb_app_state_sync',
          value: {
            metadata: { phone_number_id: number.phoneNumberId },
            state_sync: [{ type: 'contact', action: 'add', contact: { user_id: 'BSUID-9', phone_number: '250700000999' } }],
          },
        }],
      }],
    }, 'coex-contacts-1');

    await process({
      object: 'whatsapp_business_account',
      entry: [{
        id: '999888777666555',
        changes: [{
          field: 'history',
          value: {
            metadata: { phone_number_id: number.phoneNumberId, display_phone_number: '+250788894441' },
            history: [{ threads: [{ id: 'BSUID-9', messages: [
              { id: 'wamid.history.bsuid', from: 'BSUID-9', timestamp: '1710000005', type: 'text', text: { body: 'mapped contact' } },
            ] }] }],
          },
        }],
      }],
    }, 'coex-history-bsuid');

    const messages = await whatsappInbox.list({ phoneNumberId: number.phoneNumberId, limit: 20 });
    expect(messages).toHaveLength(1);
    expect(messages[0].phone).toBe('250700000999');
    expect(messages[0].direction).toBe('inbound');
  });

  it('fails readiness closed for offboarded coexistence numbers only', async () => {
    const number = await coexistenceNumber('111222333444555', '999888777666555');
    const standalone = await employeeWhatsAppNumbers.create({
      employeeId: null,
      phoneNumberId: '333444555666777',
      wabaId: '999888777666555',
      displayNumber: '+250788000222',
    });
    if (!standalone) throw new Error('Failed to create standalone test number');
    await employeeWhatsAppNumbers.markReady(standalone.id);
    expect(isNumberReadyForCloudApi(number)).toBe(true);

    await process({
      object: 'whatsapp_business_account',
      entry: [{
        id: '999888777666555',
        changes: [{
          field: 'account_update',
          value: { event: 'ACCOUNT_OFFBOARDED', waba_info: { waba_id: '999888777666555' }, phone_number_id: number.phoneNumberId },
        }],
      }],
    }, 'coex-offboard-1');

    const updated = await employeeWhatsAppNumbers.get(number.id);
    expect(updated?.onboardingState).toBe('disconnected');
    expect(isNumberReadyForCloudApi(updated!)).toBe(false);
    expect(isNumberReadyForCloudApi((await employeeWhatsAppNumbers.get(standalone.id))!)).toBe(true);
  });

  it('never sends or AI-processes top-level messages attached to a history media webhook', async () => {
    const number = await coexistenceNumber('111222333444555', '999888777666555');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{
        id: '999888777666555',
        changes: [{
          field: 'history',
          value: {
            metadata: { phone_number_id: number.phoneNumberId, display_phone_number: '+250788894441' },
            history: [{ metadata: { progress: 50 }, threads: [{ id: '250700000111', messages: [
              { id: 'wamid.history.partial', from: '250700000111', timestamp: '1710000010', type: 'text', text: { body: 'historic' } },
            ] }] }],
            // Media-asset follow-ups can attach a live-looking messages container.
            messages: [{ id: 'wamid.media.bypass', from: '250700000999', type: 'image', image: { id: 'media.bypass' } }],
          },
        }],
      }],
    };

    expect(await process(payload, 'coex-media-bypass')).toBe('COMPLETED');
    const messages = await whatsappInbox.list({ phoneNumberId: number.phoneNumberId, limit: 20 });
    expect(messages.map((message) => message.wamid)).toEqual(['wamid.history.partial']);
    expect(fetchMock).not.toHaveBeenCalled();
    const handled = vi.mocked(whatsappService.handleWebhook).mock.calls[0][0] as any;
    expect(handled.entry[0].changes[0].value.messages).toBeUndefined();
    expect(JSON.stringify(handled)).not.toContain('wamid.media.bypass');
  });

  it('parks malformed coexistence payloads as ambiguous with fixed codes', async () => {
    const number = await coexistenceNumber('111222333444555', '999888777666555');
    const result = await process({
      object: 'whatsapp_business_account',
      entry: [{
        id: '999888777666555',
        changes: [{
          field: 'history',
          value: {
            metadata: { phone_number_id: number.phoneNumberId },
            history_digest: 'opaque-shape',
          },
        }],
      }],
    }, 'coex-malformed-history');

    expect(result).toBe('AMBIGUOUS');
    const ambiguous = await whatsappWebhookEvents.listAmbiguous(10);
    expect(ambiguous.some((event) => String(event.errorMessage || '').includes('MALFORMED_HISTORY_PAYLOAD'))).toBe(true);
    const updated = await employeeWhatsAppNumbers.get(number.id);
    expect(updated?.coexistenceSyncStatus).toBe('needs_owner_action');
    expect(updated?.coexistenceSyncDetail).toBe('MALFORMED_HISTORY_PAYLOAD');
  });

  it('persists declined history sharing as a safe owner-visible missing step', async () => {
    const number = await coexistenceNumber('111222333444555', '999888777666555');
    expect(await process({
      object: 'whatsapp_business_account',
      entry: [{
        id: '999888777666555',
        changes: [{
          field: 'history',
          value: {
            metadata: { phone_number_id: number.phoneNumberId, display_phone_number: '+250788894441' },
            history: [{ errors: [{ code: 2593109, title: 'Secret title', message: 'Secret message' }] }],
          },
        }],
      }],
    }, 'coex-history-declined')).toBe('COMPLETED');

    const updated = await employeeWhatsAppNumbers.get(number.id);
    expect(updated).toMatchObject({
      coexistenceSyncStatus: 'declined',
      coexistenceSyncErrorCode: '2593109',
      coexistenceSyncDetail: 'HISTORY_SHARING_DECLINED',
    });
    expect(whatsappNumberMissingSteps(updated!)).toContain('History sharing declined; no past chats imported');
    expect(updated?.coexistenceLastLifecycleAt).toBeTruthy();
  });

  it('removes revoked contact mappings without storing contact content', async () => {
    const number = await coexistenceNumber('111222333444555', '999888777666555');
    const stateSync = (action: 'add' | 'remove') => ({
      object: 'whatsapp_business_account',
      entry: [{
        id: '999888777666555',
        changes: [{
          field: 'smb_app_state_sync',
          value: {
            metadata: { phone_number_id: number.phoneNumberId },
            state_sync: [{ type: 'contact', action, contact: { user_id: 'BSUID-REMOVE', phone_number: '250700000777' } }],
          },
        }],
      }],
    });
    await process(stateSync('add'), 'coex-contact-add');
    expect(await whatsappBusinessAppContacts.findWaId(number.phoneNumberId, 'BSUID-REMOVE')).toBe('250700000777');
    await process(stateSync('remove'), 'coex-contact-remove');
    expect(await whatsappBusinessAppContacts.findWaId(number.phoneNumberId, 'BSUID-REMOVE')).toBeNull();
  });

  it('processes ordinary live messages (explicit or legacy missing field) and keeps coexistence fields isolated', async () => {
    const number = await coexistenceNumber('111222333444555', '999888777666555');
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ messages: [{ id: 'wamid.sent' }] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    // Explicit field=messages (normal Meta shape) must be processed.
    expect(await process({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: {
        metadata: { phone_number_id: number.phoneNumberId, display_phone_number: '+250788894441' },
        contacts: [{ wa_id: '250700000111' }],
        messages: [{ id: 'wamid.live.explicit', from: '250700000111', type: 'text', text: { body: 'hello' } }],
      } }] }],
    }, 'coex-live-explicit')).toBe('COMPLETED');

    // Legacy payload without field must still be processed (backward compat).
    expect(await process({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: number.phoneNumberId },
        messages: [{ id: 'wamid.live.legacy', from: '250700000222', type: 'text', text: { body: 'legacy hello' } }],
      } }] }],
    }, 'coex-live-legacy')).toBe('COMPLETED');

    const explicit = await whatsappInbox.list({ phone: '+250700000111', limit: 10 });
    expect(explicit.some((m) => m.wamid === 'wamid.live.explicit' && m.direction === 'inbound' && m.body === 'hello')).toBe(true);
    const legacy = await whatsappInbox.list({ phone: '+250700000222', limit: 10 });
    expect(legacy.some((m) => m.wamid === 'wamid.live.legacy' && m.direction === 'inbound' && m.body === 'legacy hello')).toBe(true);

    // Coexistence-only fields must not create live inbound rows or trigger AI/send.
    fetchMock.mockClear();
    vi.mocked(whatsappService.handleWebhook).mockClear();
    expect(await process({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'smb_message_echoes', value: {
        metadata: { phone_number_id: number.phoneNumberId, display_phone_number: '+250788894441' },
        contacts: [{ user_id: 'BSUID-X', wa_id: '250700000333' }],
        message_echoes: [{ id: 'wamid.echo.only', to: '250700000333', to_user_id: 'BSUID-X', type: 'text', text: { body: 'app echo' } }],
      } }] }],
    }, 'coex-echo-isolated')).toBe('COMPLETED');
    const echoRows = await whatsappInbox.list({ phone: '+250700000333', limit: 10 });
    expect(echoRows.filter((m) => m.direction === 'inbound')).toHaveLength(0);
    // No AI/live handler should see the coexistence-only field.
    const handled = vi.mocked(whatsappService.handleWebhook).mock.calls[0]?.[0] as any;
    expect(JSON.stringify(handled || {})).not.toContain('smb_message_echoes');
  });

  it('rejects a stale onboarding transition when another update already won', async () => {
    const created = await employeeWhatsAppNumbers.create({
      employeeId: null,
      phoneNumberId: '111222333444555',
      wabaId: '999888777666555',
      displayNumber: '+250788894441',
    });
    await employeeWhatsAppNumbers.markBusinessAppActive(created.id);
    await employeeWhatsAppNumbers.markCoexistenceDisconnected(created.id);
    await employeeWhatsAppNumbers.markCoexistencePending(created.id);

    const realGet = employeeWhatsAppNumbers.get.bind(employeeWhatsAppNumbers);
    const staleGet = vi.spyOn(employeeWhatsAppNumbers, 'get').mockImplementation(async (id) => {
      const row = await realGet(id);
      return row ? { ...row, onboardingState: 'disconnected' } : row;
    });
    try {
      await expect(employeeWhatsAppNumbers.markBusinessAppActive(created.id)).rejects.toThrow('WHATSAPP_ONBOARDING_STATE_CONFLICT');
    } finally {
      staleGet.mockRestore();
    }
    expect((await employeeWhatsAppNumbers.get(created.id))?.onboardingState).toBe('coexistence_onboarding_pending');
  });
});
