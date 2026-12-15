import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

describe('WhatsApp Embedded Signup prep', () => {
  const previous = {
    WA_ACCESS_TOKEN: process.env.WA_ACCESS_TOKEN,
    WA_APP_ID: process.env.WA_APP_ID,
    WA_APP_SECRET: process.env.WA_APP_SECRET,
    WA_API_VERSION: process.env.WA_API_VERSION,
    WA_GRAPH_BASE_URL: process.env.WA_GRAPH_BASE_URL,
    WA_API_TIMEOUT_MS: process.env.WA_API_TIMEOUT_MS,
    NODE_ENV: process.env.NODE_ENV,
  };

  beforeEach(() => {
    process.env.WA_ACCESS_TOKEN = 'system-token';
    process.env.WA_APP_ID = 'app-123';
    process.env.WA_APP_SECRET = 'secret-456';
    process.env.WA_API_VERSION = 'v26.0';
    process.env.WA_GRAPH_BASE_URL = 'https://graph.facebook.com';
    process.env.WA_API_TIMEOUT_MS = '10000';
    process.env.NODE_ENV = 'test';
    vi.resetModules();
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete (process.env as any)[key];
      else (process.env as any)[key] = value;
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('exchanges an embedded signup code for an access token', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init || {} });
      return new Response(JSON.stringify({ access_token: 'biz-token', token_type: 'bearer' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }));

    const { exchangeEmbeddedSignupTokenCode } = await import('../services/whatsapp.js');
    const result = await exchangeEmbeddedSignupTokenCode({ code: 'oauth-code-1' });

    expect(result).toEqual({ access_token: 'biz-token', token_type: 'bearer' });
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe('https://graph.facebook.com/v26.0/oauth/access_token');
    expect(url.searchParams.get('client_id')).toBe('app-123');
    expect(url.searchParams.get('client_secret')).toBe('secret-456');
    expect(url.searchParams.get('code')).toBe('oauth-code-1');
    expect((calls[0].init.method || 'GET').toUpperCase()).toBe('GET');
  });

  it('rejects token exchange when code/app id/secret are missing', async () => {
    const { exchangeEmbeddedSignupTokenCode } = await import('../services/whatsapp.js');
    await expect(exchangeEmbeddedSignupTokenCode({ code: '' })).rejects.toThrow('Embedded Signup token code is required');

    delete process.env.WA_APP_ID;
    vi.resetModules();
    const { exchangeEmbeddedSignupTokenCode: exchange2 } = await import('../services/whatsapp.js');
    await expect(exchange2({ code: 'abc' })).rejects.toThrow('Embedded Signup requires WA_APP_ID');

    process.env.WA_APP_ID = 'app-123';
    delete process.env.WA_APP_SECRET;
    vi.resetModules();
    const { exchangeEmbeddedSignupTokenCode: exchange3 } = await import('../services/whatsapp.js');
    await expect(exchange3({ code: 'abc' })).rejects.toThrow('Embedded Signup requires WA_APP_SECRET');
  });

  it('surfaces Meta token exchange failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Invalid code' } }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    })));
    const { exchangeEmbeddedSignupTokenCode } = await import('../services/whatsapp.js');
    await expect(exchangeEmbeddedSignupTokenCode({ code: 'bad-code' })).rejects.toThrow('Invalid code');
  });

  it('subscribes a WABA to the app with the provided access token', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init || {} });
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }));

    const { subscribeWhatsAppBusinessAccountToApp } = await import('../services/whatsapp.js');
    const result = await subscribeWhatsAppBusinessAccountToApp({ wabaId: '123456789012345', accessToken: 'biz-token' });

    expect(result).toEqual({ success: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://graph.facebook.com/v26.0/123456789012345/subscribed_apps');
    expect((calls[0].init.method || '').toUpperCase()).toBe('POST');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer biz-token');
  });

  it('validates WABA subscription inputs', async () => {
    const { subscribeWhatsAppBusinessAccountToApp } = await import('../services/whatsapp.js');
    await expect(subscribeWhatsAppBusinessAccountToApp({ wabaId: 'bad', accessToken: 'biz-token' })).rejects.toThrow('Invalid WhatsApp Business Account ID');
    await expect(subscribeWhatsAppBusinessAccountToApp({ wabaId: '123456789012345', accessToken: '' })).rejects.toThrow('A Meta access token is required to subscribe the WABA app');
  });

  it('parses account_update partner events and ignores status/message payloads', async () => {
    const { extractWhatsAppAccountUpdateEvents } = await import('../services/whatsapp.js');

    const partnerAdded = extractWhatsAppAccountUpdateEvents({
      object: 'whatsapp_business_account',
      entry: [{
        id: '998877665544332',
        time: 1710000000,
        changes: [{
          field: 'account_update',
          value: { event: 'PARTNER_ADDED', waba_info: { waba_id: '998877665544332', owner_business_id: '111' } },
        }],
      }],
    });
    expect(partnerAdded).toEqual([
      { event: 'PARTNER_ADDED', wabaId: '998877665544332', phoneNumberId: null, raw: expect.any(Object) },
    ]);

    const partnerRemoved = extractWhatsAppAccountUpdateEvents({
      object: 'whatsapp_business_account',
      entry: [{
        id: '998877665544332',
        changes: [{
          field: 'account_update',
          value: { event: 'PARTNER_REMOVED', waba_info: { waba_id: '998877665544332' }, phone_number_id: '1234567890' },
        }],
      }],
    });
    expect(partnerRemoved[0]).toMatchObject({ event: 'PARTNER_REMOVED', wabaId: '998877665544332', phoneNumberId: '1234567890' });

    const ignoredStatus = extractWhatsAppAccountUpdateEvents({
      object: 'whatsapp_business_account',
      entry: [{
        id: 'waba-1',
        changes: [{
          field: 'messages',
          value: { statuses: [{ id: 'wamid.1', status: 'delivered' }] },
        }],
      }],
    });
    expect(ignoredStatus).toEqual([]);

    const ignoredMessage = extractWhatsAppAccountUpdateEvents({
      entry: [{ changes: [{ value: { messages: [{ id: 'wamid.2', from: '2507', type: 'text', text: { body: 'hi' } }] } }] }],
    });
    expect(ignoredMessage).toEqual([]);
  });

  it('registers a number using an explicit access token when provided', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init || {} });
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }));

    delete process.env.WA_ACCESS_TOKEN;
    vi.resetModules();
    const { registerWhatsAppNumber } = await import('../services/whatsapp.js');
    await registerWhatsAppNumber({ phoneNumberId: '123456789012345', pin: '123456', accessToken: 'biz-token-from-signup' });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://graph.facebook.com/v26.0/123456789012345/register');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer biz-token-from-signup');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ messaging_product: 'whatsapp', pin: '123456' });
  });
});
