import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

import { createApp } from '../app';
import { sql } from '../db/connection';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';
import * as whatsappService from '../services/whatsapp';

let app: ReturnType<typeof createApp>;

async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

async function reset() {
  for (const table of [
    'whatsapp_inbox_events',
    'whatsapp_webhook_events',
    'whatsapp_manual_sends',
    'whatsapp_messages',
    'whatsapp_conversations',
    'employee_whatsapp_numbers',
    'customers',
    'employees',
    'rate_limits',
  ]) {
    await sql.run(`DELETE FROM ${table}`).catch(() => {});
  }
}

const businessAppSession = {
  type: 'WA_EMBEDDED_SIGNUP',
  event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
  data: { waba_id: '999888777666555', phone_number_id: '111222333444555' },
};

describe('owner-only coexistence onboarding', () => {
  const previous = {
    WA_APP_ID: process.env.WA_APP_ID,
    WA_APP_SECRET: process.env.WA_APP_SECRET,
    WA_ACCESS_TOKEN: process.env.WA_ACCESS_TOKEN,
    WA_TOKEN_ENCRYPTION_KEY: process.env.WA_TOKEN_ENCRYPTION_KEY,
    WA_TOKEN_ENCRYPTION_KEY_ID: process.env.WA_TOKEN_ENCRYPTION_KEY_ID,
    WA_COEXISTENCE_ENABLED: process.env.WA_COEXISTENCE_ENABLED,
    WA_EMBEDDED_SIGNUP_VERSION: process.env.WA_EMBEDDED_SIGNUP_VERSION,
  };

  beforeEach(async () => {
    vi.restoreAllMocks();
    process.env.WA_APP_ID = 'app-123';
    process.env.WA_APP_SECRET = 'secret-456';
    process.env.WA_ACCESS_TOKEN = 'system-token';
    process.env.WA_TOKEN_ENCRYPTION_KEY = 'b'.repeat(64);
    process.env.WA_TOKEN_ENCRYPTION_KEY_ID = 'coexistence-test-key';
    process.env.WA_COEXISTENCE_ENABLED = 'true';
    delete process.env.WA_EMBEDDED_SIGNUP_VERSION;
    app = createApp();
    await reset();
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete (process.env as Record<string, string | undefined>)[key];
      else (process.env as Record<string, string | undefined>)[key] = value;
    }
  });

  it('does not expose Embedded Signup configuration to anonymous sessions', async () => {
    await request(app).get('/api/whatsapp/embedded-signup/config').expect(401);
  });

  it('returns the version and feature gate without secrets', async () => {
    const owner = await ownerAgent();
    const res = await owner.get('/api/whatsapp/embedded-signup/config').expect(200);
    expect(res.body.embeddedSignupVersion).toBe('v4');
    expect(res.body.coexistenceEnabled).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain('secret-456');
  });

  it('skips PIN registration only after Meta confirms Business App coexistence', async () => {
    const owner = await ownerAgent();
    const subscribe = vi.spyOn(whatsappService, 'subscribeWhatsAppBusinessAccountToApp').mockResolvedValue({ success: true });
    vi.spyOn(whatsappService, 'exchangeEmbeddedSignupTokenCode').mockResolvedValue({ access_token: 'biz-token', token_type: 'bearer' });
    const verify = vi.spyOn(whatsappService, 'verifyMetaPhoneNumber').mockResolvedValue({
      id: '111222333444555',
      display_phone_number: '+250788894441',
      platform_type: 'CLOUD_API',
      is_on_biz_app: true,
    } as any);
    const register = vi.spyOn(whatsappService, 'registerWhatsAppNumber').mockResolvedValue(undefined as any);

    const res = await owner.post('/api/whatsapp/numbers/embedded-signup/complete').send({
      code: 'auth-code-2',
      wabaId: '999888777666555',
      phoneNumberId: '111222333444555',
      displayNumber: '+250788894441',
      signupSession: businessAppSession,
    }).expect(200);

    expect(verify).toHaveBeenCalledWith('111222333444555', 'biz-token');
    expect(subscribe).toHaveBeenCalledWith({
      wabaId: '999888777666555',
      accessToken: 'biz-token',
      fields: ['messages', 'account_update', 'history', 'smb_app_state_sync', 'smb_message_echoes'],
    });
    expect(register).not.toHaveBeenCalled();
    expect(res.body.steps).toMatchObject({ registerNumber: 'skipped', coexistenceOnboarding: 'ok', connectNumber: 'ok' });
    expect(res.body.number).toMatchObject({ onboardingState: 'coexistence_active', coexistenceLinkStatus: 'active', registrationState: 'ready' });
    expect(JSON.stringify(res.body)).not.toContain('biz-token');

    const stored = await employeeWhatsAppNumbers.getByPhoneNumberId('111222333444555');
    expect(stored?.onboardingState).toBe('coexistence_active');
    expect(stored?.cloudApiRegistered).toBe(true);
  });

  it('blocks manual Cloud API registration for a confirmed coexistence number', async () => {
    const owner = await ownerAgent();
    vi.spyOn(whatsappService, 'exchangeEmbeddedSignupTokenCode').mockResolvedValue({ access_token: 'biz-token' });
    vi.spyOn(whatsappService, 'subscribeWhatsAppBusinessAccountToApp').mockResolvedValue({ success: true });
    vi.spyOn(whatsappService, 'verifyMetaPhoneNumber').mockResolvedValue({
      id: '111222333444555', platform_type: 'CLOUD_API', is_on_biz_app: true,
    } as any);
    const register = vi.spyOn(whatsappService, 'registerWhatsAppNumber').mockResolvedValue(undefined as any);

    await owner.post('/api/whatsapp/numbers/embedded-signup/complete').send({
      code: 'auth-code-3',
      wabaId: '999888777666555',
      phoneNumberId: '111222333444555',
      displayNumber: '+250788894441',
      signupSession: businessAppSession,
    }).expect(200);

    const stored = await employeeWhatsAppNumbers.getByPhoneNumberId('111222333444555');
    const blocked = await owner.post(`/api/whatsapp/numbers/${stored!.id}/register`).send({ pin: '123456' }).expect(409);
    expect(blocked.body.error).toContain('Manual Cloud API registration is blocked');
    expect(register).not.toHaveBeenCalled();
  });

  it('fails closed when Meta does not confirm the coexistence evidence', async () => {
    const owner = await ownerAgent();
    vi.spyOn(whatsappService, 'exchangeEmbeddedSignupTokenCode').mockResolvedValue({ access_token: 'biz-token' });
    vi.spyOn(whatsappService, 'subscribeWhatsAppBusinessAccountToApp').mockResolvedValue({ success: true });
    vi.spyOn(whatsappService, 'verifyMetaPhoneNumber').mockResolvedValue({
      id: '111222333444555', platform_type: 'CLOUD_API', is_on_biz_app: false,
    } as any);
    const register = vi.spyOn(whatsappService, 'registerWhatsAppNumber').mockResolvedValue(undefined as any);

    const res = await owner.post('/api/whatsapp/numbers/embedded-signup/complete').send({
      code: 'auth-code-4',
      wabaId: '999888777666555',
      phoneNumberId: '111222333444555',
      displayNumber: '+250788894441',
      signupSession: businessAppSession,
    }).expect(400);

    expect(res.body.error).toContain('Meta did not confirm');
    expect(register).not.toHaveBeenCalled();
    const stored = await employeeWhatsAppNumbers.getByPhoneNumberId('111222333444555');
    expect(stored?.onboardingState).toBe('error_needs_owner_action');
    expect(stored?.connectionStatus).not.toBe('connected');
  });

  it('rejects malformed session responses before any Meta call', async () => {
    const owner = await ownerAgent();
    const verify = vi.spyOn(whatsappService, 'verifyMetaPhoneNumber');

    await owner.post('/api/whatsapp/numbers/embedded-signup/complete').send({
      code: 'auth-code-5',
      wabaId: '999888777666555',
      phoneNumberId: '111222333444555',
      displayNumber: '+250788894441',
      signupSession: { type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { phone_number_id: 'bad' } },
    }).expect(400);

    expect(verify).not.toHaveBeenCalled();
  });
});
