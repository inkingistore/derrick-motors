import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * Meta Cloud API send certainty.
 *
 * The distribution pipeline relies on this distinction:
 *   - `WhatsAppApiError` = Meta explicitly rejected the request, so the
 *     message was not accepted (retry only when `retryable`).
 *   - `WhatsAppDeliveryOutcomeUnknownError` = the request may have reached
 *     Meta, so the distribution must stay AMBIGUOUS and must never be resent
 *     automatically.
 *
 * These tests exercise the real `sendText`/`sendTemplate` entry points with a
 * stubbed `fetch`, covering success, HTTP rejection, server error, connection
 * failure, timeout, missing message id and unreadable responses.
 */

type WhatsAppModule = typeof import('../services/whatsapp.js');

const previous = {
  WA_ACCESS_TOKEN: process.env.WA_ACCESS_TOKEN,
  WA_PHONE_NUMBER_ID: process.env.WA_PHONE_NUMBER_ID,
  WA_API_VERSION: process.env.WA_API_VERSION,
  WA_API_TIMEOUT_MS: process.env.WA_API_TIMEOUT_MS,
  WA_VERIFY_TOKEN: process.env.WA_VERIFY_TOKEN,
};

async function load(): Promise<WhatsAppModule> {
  vi.resetModules();
  return import('../services/whatsapp.js');
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function unreadableResponse(status: number): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      throw new SyntaxError('unreadable JSON');
    },
  } as unknown as Response;
}

function sentBody(fetchMock: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  return JSON.parse(String(call[1].body)) as Record<string, unknown>;
}

beforeEach(() => {
  process.env.WA_ACCESS_TOKEN = 'test-meta-token';
  process.env.WA_PHONE_NUMBER_ID = '1234567890';
  process.env.WA_API_VERSION = 'v26.0';
  process.env.WA_API_TIMEOUT_MS = '1000';
});

afterEach(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Meta WhatsApp send: definite vs uncertain outcome', () => {
  it('returns the message id on a successful text send', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, { messages: [{ id: 'wamid.ok' }] }));
    vi.stubGlobal('fetch', fetchMock);
    const mod = await load();

    const result = await mod.sendText('+250700000001', 'Hello');

    expect(result.messages[0].id).toBe('wamid.ok');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/1234567890/messages');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-meta-token');
    expect(sentBody(fetchMock)).toMatchObject({
      messaging_product: 'whatsapp',
      to: '250700000001',
      type: 'text',
      text: { body: 'Hello' },
    });
  });

  it('sends an approved template outside the 24-hour window, never free-form text', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, { messages: [{ id: 'wamid.tpl' }] }));
    vi.stubGlobal('fetch', fetchMock);
    const mod = await load();

    await mod.sendTemplate('+250700000001', 'broker_vehicle_offer', 'en', ['Toyota RAV4', 'RWF 20,000,000']);

    const body = sentBody(fetchMock);
    expect(body.type).toBe('template');
    expect(body).not.toHaveProperty('text');
    expect(body.template).toMatchObject({ name: 'broker_vehicle_offer', language: { code: 'en' } });
    expect((body.template as { components: Array<{ parameters: unknown[] }> }).components[0].parameters).toHaveLength(2);
  });

  it('classifies a Meta 400 rejection as a definite, non-retryable API error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(400, { error: { message: 'Invalid parameter' } })));
    const mod = await load();

    const err = await mod.sendText('+250700000001', 'Hello').catch((e) => e);
    expect(err).toBeInstanceOf(mod.WhatsAppApiError);
    expect(err.status).toBe(400);
    expect(err.retryable).toBe(false);
    expect(err).not.toBeInstanceOf(mod.WhatsAppDeliveryOutcomeUnknownError);
  });

  it('classifies HTTP 429 as a definite but retryable API error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(429, { error: { message: 'Rate limit hit' } })));
    const mod = await load();

    const err = await mod.sendText('+250700000001', 'Hello').catch((e) => e);
    expect(err).toBeInstanceOf(mod.WhatsAppApiError);
    expect(err.status).toBe(429);
    expect(err.retryable).toBe(true);
  });

  it('treats an HTTP 5xx as an uncertain outcome, not a definite rejection', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(503, { error: { message: 'Service unavailable' } })));
    const mod = await load();

    await expect(mod.sendText('+250700000001', 'Hello')).rejects.toBeInstanceOf(
      mod.WhatsAppDeliveryOutcomeUnknownError
    );
  });

  it('treats a connection failure as an uncertain outcome', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed');
    }));
    const mod = await load();

    const err = await mod.sendText('+250700000001', 'Hello').catch((e) => e);
    expect(err).toBeInstanceOf(mod.WhatsAppDeliveryOutcomeUnknownError);
    expect(err.message).toContain('network failure');
  });

  it('aborts a hung request after WA_API_TIMEOUT_MS and reports an uncertain outcome', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      const signal = init?.signal as AbortSignal;
      signal.addEventListener('abort', () => {
        reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
      });
    })));
    const mod = await load();

    const pending = mod.sendText('+250700000001', 'Hello');
    const assertion = expect(pending).rejects.toBeInstanceOf(mod.WhatsAppDeliveryOutcomeUnknownError);
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  it('treats a success response without a WhatsApp message id as uncertain', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, { messages: [] })));
    const mod = await load();

    await expect(mod.sendText('+250700000001', 'Hello')).rejects.toBeInstanceOf(
      mod.WhatsAppDeliveryOutcomeUnknownError
    );
  });

  it('treats an unreadable success response as uncertain', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => unreadableResponse(200)));
    const mod = await load();

    await expect(mod.sendText('+250700000001', 'Hello')).rejects.toBeInstanceOf(
      mod.WhatsAppDeliveryOutcomeUnknownError
    );
  });

  it('still reports a definite API error when a 4xx body is unreadable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => unreadableResponse(400)));
    const mod = await load();

    const err = await mod.sendText('+250700000001', 'Hello').catch((e) => e);
    expect(err).toBeInstanceOf(mod.WhatsAppApiError);
    expect(err.status).toBe(400);
    expect(err.retryable).toBe(false);
  });
});
