import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildEmbeddedSignupExtras,
  canTransitionOnboardingState,
  classifyCoexistenceWebhook,
  coexistenceEnabled,
  detectCoexistenceWebhookIssues,
  embeddedSignupVersion,
  embeddedSignupVersionSetting,
  parseEmbeddedSignupSessionEvent,
  uniqueCoexistenceMessages,
} from '../services/whatsapp-coexistence';

describe('WhatsApp coexistence foundations', () => {
  const previous = {
    WA_COEXISTENCE_ENABLED: process.env.WA_COEXISTENCE_ENABLED,
    WA_EMBEDDED_SIGNUP_VERSION: process.env.WA_EMBEDDED_SIGNUP_VERSION,
  };

  beforeEach(() => {
    delete process.env.WA_COEXISTENCE_ENABLED;
    delete process.env.WA_EMBEDDED_SIGNUP_VERSION;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete (process.env as Record<string, string | undefined>)[key];
      else (process.env as Record<string, string | undefined>)[key] = value;
    }
  });

  it('keeps coexistence disabled by default and v4 as the fallback version', () => {
    expect(coexistenceEnabled()).toBe(false);
    expect(embeddedSignupVersion()).toBe('v4');
    expect(embeddedSignupVersionSetting()).toEqual({ version: 'v4', invalidValue: false });
    process.env.WA_COEXISTENCE_ENABLED = 'true';
    process.env.WA_EMBEDDED_SIGNUP_VERSION = 'v9';
    expect(coexistenceEnabled()).toBe(true);
    expect(embeddedSignupVersion()).toBe('v4');
    expect(embeddedSignupVersionSetting()).toEqual({ version: 'v4', invalidValue: true });
  });

  it('builds version-specific Embedded Signup extras only when enabled', () => {
    expect(buildEmbeddedSignupExtras('v4', false)).toEqual({ version: 'v4' });
    expect(buildEmbeddedSignupExtras('v4', true)).toEqual({ version: 'v4', featureType: 'whatsapp_business_app_onboarding' });
    expect(buildEmbeddedSignupExtras('v5', true)).toEqual({ version: 'v5' });
    expect(buildEmbeddedSignupExtras('v5', false)).toEqual({
      version: 'v5',
      features: [{ name: 'whatsapp_business_app_onboarding', enabled: false }],
    });
  });

  it('parses v4 and v5 Business App onboarding sessions with isolated field names', () => {
    const v4 = parseEmbeddedSignupSessionEvent('v4', {
      type: 'WA_EMBEDDED_SIGNUP',
      event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
      data: { waba_id: '999888777666555', phone_number_id: '111222333444555' },
    });
    expect(v4).toMatchObject({
      version: 'v4',
      event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
      phoneNumberId: '111222333444555',
      messagingAccountId: '999888777666555',
      isOnBusinessApp: true,
    });

    const v5 = parseEmbeddedSignupSessionEvent('v5', {
      type: 'WA_EMBEDDED_SIGNUP',
      event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
      data: {
        messaging_account_ids: ['999888777666555'],
        phone_number_id: '111222333444555',
        is_on_biz_app: true,
      },
    });
    expect(v5).toMatchObject({
      version: 'v5',
      messagingAccountId: '999888777666555',
      isOnBusinessApp: true,
    });
  });

  it('rejects malformed or version-mismatched session payloads without echoing them', () => {
    expect(() => parseEmbeddedSignupSessionEvent('v4', { type: 'OTHER', data: {} })).toThrow('Invalid Embedded Signup session payload');
    expect(() => parseEmbeddedSignupSessionEvent('v4', {
      type: 'WA_EMBEDDED_SIGNUP',
      event: 'FINISH',
      data: { phone_number_id: 'abc' },
    })).toThrow('Invalid Embedded Signup phone number ID');
    expect(() => parseEmbeddedSignupSessionEvent('v5', {
      type: 'WA_EMBEDDED_SIGNUP',
      event: 'FINISH',
      data: { waba_id: '999888777666555', phone_number_id: '111222333444555' },
    })).toThrow('Invalid Embedded Signup messaging account ID');
  });

  it('allows only explicit onboarding state transitions', () => {
    expect(canTransitionOnboardingState('standalone_cloud_api', 'coexistence_onboarding_pending')).toBe(true);
    expect(canTransitionOnboardingState('coexistence_onboarding_pending', 'coexistence_active')).toBe(true);
    expect(canTransitionOnboardingState('coexistence_active', 'disconnected')).toBe(true);
    expect(canTransitionOnboardingState('standalone_cloud_api', 'coexistence_active')).toBe(false);
    expect(canTransitionOnboardingState('disconnected', 'coexistence_active')).toBe(false);
    expect(canTransitionOnboardingState('error_needs_owner_action', 'coexistence_onboarding_pending')).toBe(true);
  });

  it('classifies history, echo, contact sync and lifecycle payloads with exact provenance', () => {
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{
        id: '999888777666555',
        changes: [
          {
            field: 'history',
            value: {
              metadata: { phone_number_id: '111222333444555', display_phone_number: '+250788894441' },
              history: [{ metadata: { progress: 100, phase: 1 }, threads: [{ id: '250700000111', messages: [
                { id: 'wamid.history.in', from: '250700000111', timestamp: '1710000000', type: 'text', text: { body: 'hello' } },
              ] }] }],
            },
          },
          {
            field: 'smb_message_echoes',
            value: {
              metadata: { phone_number_id: '111222333444555', display_phone_number: '+250788894441' },
              contacts: [{ user_id: 'BSUID-1', wa_id: '250700000111' }],
              message_echoes: [{ id: 'wamid.echo.out', to: '250700000111', to_user_id: 'BSUID-1', type: 'text', text: { body: 'sent from app' } }],
            },
          },
          {
            field: 'smb_app_state_sync',
            value: {
              metadata: { phone_number_id: '111222333444555' },
              state_sync: [{ type: 'contact', action: 'add', contact: { user_id: 'BSUID-1', phone_number: '250700000111' } }],
            },
          },
          {
            field: 'account_update',
            value: { event: 'ACCOUNT_OFFBOARDED', waba_info: { waba_id: '999888777666555' }, disconnection_info: { reason: 'OWNER_INITIATED', initiated_by: 'BUSINESS_OWNER' } },
          },
        ],
      }],
    };

    const events = classifyCoexistenceWebhook(payload);
    expect(events.map((event) => event.kind)).toEqual(['history', 'smb_message_echoes', 'smb_app_state_sync', 'account_update']);
    expect(events[0].phoneNumberId).toBe('111222333444555');
    expect(events[0].messages[0]).toMatchObject({ wamid: 'wamid.history.in', direction: 'inbound', provenance: 'history', customerPhone: '250700000111' });
    expect(events[1].messages[0]).toMatchObject({ wamid: 'wamid.echo.out', direction: 'outbound', provenance: 'whatsapp_business_app', customerPhone: '250700000111' });
    expect(events[2].contacts[0]).toMatchObject({ userId: 'BSUID-1', waId: '250700000111', action: 'add' });
    expect(events[3].lifecycle).toMatchObject({ event: 'ACCOUNT_OFFBOARDED', wabaId: '999888777666555' });
    // Message content stays in the internal `raw` reference for safe description;
    // it is never copied into classifier metadata, API responses, or logs.
    expect(Object.keys(events[1].messages[0])).not.toContain('body');
  });

  it('deduplicates repeated message references before persistence', () => {
    const payload = {
      entry: [{
        id: '999888777666555',
        changes: [{
          field: 'smb_message_echoes',
          value: {
            metadata: { phone_number_id: '111222333444555' },
            message_echoes: [
              { id: 'wamid.same', to: '250700000111', type: 'text', text: { body: 'first' } },
              { id: 'wamid.same', to: '250700000111', type: 'text', text: { body: 'second' } },
            ],
          },
        }],
      }],
    };
    expect(uniqueCoexistenceMessages(classifyCoexistenceWebhook(payload))).toHaveLength(1);
  });

  it('records only numeric history sync outcomes and no Meta error text', () => {
    const declined = {
      entry: [{
        id: '999888777666555',
        changes: [{
          field: 'history',
          value: {
            metadata: { phone_number_id: '111222333444555' },
            history: [{ errors: [{ code: 2593109, title: 'History sync is turned off', message: 'Secret-ish title' }] }],
          },
        }],
      }],
    };
    const classified = classifyCoexistenceWebhook(declined);
    expect(classified[0].syncErrorCode).toBe(2593109);
    expect(JSON.stringify(classified)).not.toContain('Secret-ish title');

    expect(detectCoexistenceWebhookIssues(declined)).toEqual([{
      phoneNumberId: '111222333444555',
      code: 'HISTORY_SHARING_DECLINED',
      errorCode: 2593109,
      syncStatus: 'declined',
      ambiguous: false,
    }]);

    const completed = {
      entry: [{
        id: '999888777666555',
        changes: [{
          field: 'history',
          value: {
            metadata: { phone_number_id: '111222333444555' },
            history: [{ metadata: { progress: 100 } }],
          },
        }],
      }],
    };
    expect(detectCoexistenceWebhookIssues(completed)).toMatchObject([
      { code: 'HISTORY_SYNC_COMPLETE', syncStatus: 'complete', ambiguous: false },
    ]);
  });

  it('flags malformed coexistence fields as ambiguous without retaining payload text', () => {
    const malformed = {
      entry: [{
        id: '999888777666555',
        changes: [
          { field: 'history', value: { metadata: { phone_number_id: '111222333444555' }, history_digest: 'opaque' } },
          { field: 'smb_app_state_sync', value: { metadata: { phone_number_id: '111222333444555' } } },
          { field: 'smb_message_echoes', value: { metadata: { phone_number_id: '111222333444555' } } },
        ],
      }],
    };
    const issues = detectCoexistenceWebhookIssues(malformed);
    expect(issues.map((issue) => issue.code)).toEqual([
      'MALFORMED_HISTORY_PAYLOAD',
      'MALFORMED_CONTACT_SYNC_PAYLOAD',
      'MALFORMED_MESSAGE_ECHO_PAYLOAD',
    ]);
    expect(issues.every((issue) => issue.ambiguous && issue.syncStatus === 'needs_owner_action')).toBe(true);
    expect(JSON.stringify(issues)).not.toContain('opaque');
  });
});
