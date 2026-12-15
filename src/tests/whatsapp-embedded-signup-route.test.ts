import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

vi.mock('../services/whatsapp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/whatsapp')>();
  return {
    ...actual,
    sendText: vi.fn().mockResolvedValue({ messages: [{ id: 'wamid.mock-text' }] }),
    sendTemplate: vi.fn().mockResolvedValue({ messages: [{ id: 'wamid.mock-template' }] }),
  };
});

import { createApp } from '../app';
import { sql } from '../db/connection';
import { employees } from '../db/employees';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';
import * as whatsappService from '../services/whatsapp';

let app: ReturnType<typeof createApp>;

async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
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

describe('WhatsApp Embedded Signup completion route', () => {
  const prev = {
    WA_APP_ID: process.env.WA_APP_ID,
    WA_APP_SECRET: process.env.WA_APP_SECRET,
    WA_ACCESS_TOKEN: process.env.WA_ACCESS_TOKEN,
    WA_TOKEN_ENCRYPTION_KEY: process.env.WA_TOKEN_ENCRYPTION_KEY,
    WA_TOKEN_ENCRYPTION_KEY_ID: process.env.WA_TOKEN_ENCRYPTION_KEY_ID,
  };

  beforeEach(async () => {
    vi.restoreAllMocks();
    process.env.WA_APP_ID = 'app-123';
    process.env.WA_APP_SECRET = 'secret-456';
    process.env.WA_ACCESS_TOKEN = 'system-token';
    process.env.WA_TOKEN_ENCRYPTION_KEY = 'a'.repeat(64); // 32-byte hex key (test only)
    process.env.WA_TOKEN_ENCRYPTION_KEY_ID = 'test-key-1';
    app = createApp();
    await reset();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete (process.env as any)[k];
      else (process.env as any)[k] = v;
    }
  });

  it('completes onboarding, persists token server-side, and never exposes token', async () => {
    const owner = await ownerAgent();
    const exchange = vi.spyOn(whatsappService, 'exchangeEmbeddedSignupTokenCode').mockResolvedValue({ access_token: 'biz-token', token_type: 'bearer' });
    const subscribe = vi.spyOn(whatsappService, 'subscribeWhatsAppBusinessAccountToApp').mockResolvedValue({ success: true });
    const verify = vi.spyOn(whatsappService, 'verifyMetaPhoneNumber').mockResolvedValue({ id: '111222333444555', display_phone_number: '+250788000111', verified_name: 'DM', quality_rating: 'GREEN' } as any);
    const register = vi.spyOn(whatsappService, 'registerWhatsAppNumber').mockResolvedValue(undefined as any);

    const res = await owner.post('/api/whatsapp/numbers/embedded-signup/complete').send({
      code: 'auth-code-1',
      wabaId: '999888777666555',
      phoneNumberId: '111222333444555',
      displayNumber: '+250788000111',
      pin: '123456',
    }).expect(200);

    expect(exchange).toHaveBeenCalledWith({ code: 'auth-code-1' });
    expect(subscribe).toHaveBeenCalledWith({ wabaId: '999888777666555', accessToken: 'biz-token' });
    expect(verify).toHaveBeenCalledWith('111222333444555');
    expect(register).toHaveBeenCalledWith({ phoneNumberId: '111222333444555', pin: '123456', accessToken: 'biz-token' });

    expect(res.body.ok).toBe(true);
    expect(res.body.number).toMatchObject({
      phoneNumberId: '111222333444555',
      wabaId: '999888777666555',
      displayNumber: '+250788000111',
      connectionStatus: 'connected',
      verificationStatus: 'verified',
      cloudApiRegistered: true,
      registrationState: 'ready',
    });
    expect(res.body.number.metaAccessToken).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('biz-token');

    const stored = await employeeWhatsAppNumbers.getByPhoneNumberId('111222333444555');
    expect(stored?.metaAccessToken).toBeNull();
    expect(stored?.metaAccessTokenStored).toBe(true);
    const decrypted = await employeeWhatsAppNumbers.getDecryptedMetaAccessTokenByPhoneNumberId('111222333444555');
    expect(decrypted).toBe('biz-token');
    // Raw DB column is encrypted, never plaintext.
    const rawRow = await sql.get<{ meta_access_token: string }>('SELECT meta_access_token FROM employee_whatsapp_numbers WHERE phone_number_id=?', ['111222333444555']);
    expect(rawRow?.meta_access_token).toMatch(/^enc:v1:/);
    expect(rawRow?.meta_access_token).not.toContain('biz-token');
    expect(stored?.connectionStatus).toBe('connected');
    expect(stored?.verificationStatus).toBe('verified');
    expect(stored?.cloudApiRegistered).toBe(true);

    // List endpoint must not leak token.
    const list = await owner.get('/api/whatsapp/numbers').expect(200);
    expect(JSON.stringify(list.body)).not.toContain('biz-token');
    expect(list.body.numbers[0].metaAccessToken).toBeUndefined();
  });

  it('fails safely when registration fails (no connected state) and reports step failure', async () => {
    const owner = await ownerAgent();
    vi.spyOn(whatsappService, 'exchangeEmbeddedSignupTokenCode').mockResolvedValue({ access_token: 'biz-token', token_type: 'bearer' });
    vi.spyOn(whatsappService, 'subscribeWhatsAppBusinessAccountToApp').mockResolvedValue({ success: true });
    vi.spyOn(whatsappService, 'verifyMetaPhoneNumber').mockResolvedValue({ id: '111222333444555' } as any);
    vi.spyOn(whatsappService, 'registerWhatsAppNumber').mockRejectedValue(new Error('Meta register failed'));

    const res = await owner.post('/api/whatsapp/numbers/embedded-signup/complete').send({
      code: 'auth-code-1',
      wabaId: '999888777666555',
      phoneNumberId: '111222333444555',
      displayNumber: '+250788000111',
      pin: '123456',
    }).expect(400);

    expect(res.body.error).toContain('Meta register failed');
    expect(res.body.steps.exchangeToken).toBe('ok');
    expect(res.body.steps.subscribeWaba).toBe('ok');
    expect(res.body.steps.verifyNumber).toBe('ok');
    expect(res.body.steps.registerNumber).toBe('failed');
    expect(res.body.number.connectionStatus).not.toBe('connected');
    expect(JSON.stringify(res.body)).not.toContain('biz-token');

    const stored = await employeeWhatsAppNumbers.getByPhoneNumberId('111222333444555');
    expect(stored?.metaAccessToken).toBeNull();
    expect(stored?.metaAccessTokenStored).toBe(true);
    expect(await employeeWhatsAppNumbers.getDecryptedMetaAccessTokenByPhoneNumberId('111222333444555')).toBe('biz-token'); // stored before verify/register steps
    expect(stored?.verificationStatus).toBe('verified');
    expect(stored?.cloudApiRegistered).toBe(false);
    expect(stored?.connectionStatus).toBe('pending');
  });
});
