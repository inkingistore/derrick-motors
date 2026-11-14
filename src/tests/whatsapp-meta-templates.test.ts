import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

describe('Meta WhatsApp template synchronization client', () => {
  const previous = {
    WA_ACCESS_TOKEN: process.env.WA_ACCESS_TOKEN,
    WA_API_VERSION: process.env.WA_API_VERSION,
    WA_API_TIMEOUT_MS: process.env.WA_API_TIMEOUT_MS,
  };

  beforeEach(() => {
    process.env.WA_ACCESS_TOKEN = 'test-meta-token';
    process.env.WA_API_VERSION = 'v26.0';
    process.env.WA_API_TIMEOUT_MS = '10000';
    vi.resetModules();
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('follows Meta pagination securely and sends the token only in the Authorization header', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init: init || {} });
      if (calls.length === 1) return new Response(JSON.stringify({
        data: [{ name: 'approved_one', language: 'en_US', status: 'APPROVED' }],
        paging: { next: 'https://graph.facebook.com/v26.0/1234567890/message_templates?after=cursor&access_token=leaked-token' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ data: [{ name: 'pending_two', language: 'en_US', status: 'PENDING' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    const { fetchMetaMessageTemplates } = await import('../services/whatsapp.js');
    const templates = await fetchMetaMessageTemplates('1234567890');
    expect(templates.map((template) => template.name)).toEqual(['approved_one', 'pending_two']);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toContain('fields=name%2Clanguage%2Cstatus%2Ccategory%2Ccomponents');
    expect(calls[0].init.headers).toMatchObject({ Authorization: 'Bearer test-meta-token' });
    expect(calls[1].url).not.toContain('access_token=');
  });

  it('verifies a registered Phone Number ID against Meta before it can be marked connected', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: '123456789012345', display_phone_number: '+250700000001', verified_name: 'Derrick Motors', quality_rating: 'GREEN', platform_type: 'CLOUD_API' }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const { verifyMetaPhoneNumber } = await import('../services/whatsapp.js');
    const result = await verifyMetaPhoneNumber('123456789012345');
    expect(result.id).toBe('123456789012345');
    expect(result.verified_name).toBe('Derrick Motors');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a malformed WABA ID before making a network request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { fetchMetaMessageTemplates } = await import('../services/whatsapp.js');
    await expect(fetchMetaMessageTemplates('https://evil.example')).rejects.toThrow('Invalid WhatsApp Business Account ID');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
