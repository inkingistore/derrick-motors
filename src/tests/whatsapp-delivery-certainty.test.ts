import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { sql } from '../db/connection';
import { sendOutbound } from '../services/whatsapp-outbound';
import * as whatsapp from '../services/whatsapp';
import { ensureWhatsAppSchema } from '../db/whatsapp-schema';

/**
 * Phase 1.3 delivery certainty / bypass prevention.
 * - Legacy direct send wrappers are disabled (no ledger bypass).
 * - Outbound ledger classifies Meta outcomes: definite pre-handoff failures vs uncertain handoff.
 * - Provider acceptance + local markSent failure remains AMBIGUOUS with provider evidence preserved.
 */

const previous = {
  WA_ACCESS_TOKEN: process.env.WA_ACCESS_TOKEN,
  WA_PHONE_NUMBER_ID: process.env.WA_PHONE_NUMBER_ID,
  WA_API_VERSION: process.env.WA_API_VERSION,
  WA_API_TIMEOUT_MS: process.env.WA_API_TIMEOUT_MS,
  WA_VERIFY_TOKEN: process.env.WA_VERIFY_TOKEN,
};

const originalFetch = globalThis.fetch;
let fetchMock: ReturnType<typeof vi.fn>;

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}
function unreadableResponse(status: number): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => { throw new SyntaxError('unreadable JSON'); } } as unknown as Response;
}

async function reset() {
  await ensureWhatsAppSchema();
  for (const table of ['whatsapp_outbound_reconciliation_audit', 'whatsapp_outbound_intents']) {
    await sql.run(`DELETE FROM ${table}`).catch(() => {});
  }
}

beforeEach(async () => {
  process.env.WA_ACCESS_TOKEN = 'test-meta-token';
  process.env.WA_PHONE_NUMBER_ID = '1234567890';
  process.env.WA_API_VERSION = 'v26.0';
  process.env.WA_API_TIMEOUT_MS = '1000';
  fetchMock = vi.fn();
  globalThis.fetch = fetchMock as any;
  await reset();
});

afterEach(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete (process.env as any)[key];
    else (process.env as any)[key] = value;
  }
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Legacy wrapper bypass prevention', () => {
  it('sendText/sendTemplate/sendMedia throw and do not call transport', async () => {
    await expect((whatsapp.sendText as any)('+250700000001', 'Hello')).rejects.toThrow(/WHATSAPP_DIRECT_SEND_DISABLED/);
    await expect((whatsapp.sendTemplate as any)('+250700000001', 't', 'en', [])).rejects.toThrow(/WHATSAPP_DIRECT_SEND_DISABLED/);
    await expect((whatsapp.sendMedia as any)({})).rejects.toThrow(/WHATSAPP_DIRECT_SEND_DISABLED/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not export postWhatsAppMessage transport from whatsapp.ts', () => {
    expect('postWhatsAppMessage' in whatsapp).toBe(false);
  });
});

describe('sendOutbound definite vs uncertain outcome', () => {
  const base = {
    sourceKind: 'manual_text' as const,
    sourceRef: 'conv-1',
    phoneNumberId: '1234567890',
    toPhone: '+250700000001',
    kind: 'text' as const,
    payload: { type: 'text', text: { body: 'Hello' } },
  };

  it('returns SENT with provider message id on success', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { messages: [{ id: 'wamid.ok' }] }));
    const result = await sendOutbound({ ...base, idempotencyKey: 'ok-1' });
    expect(result.sent).toBe(true);
    expect(result.ambiguous).toBe(false);
    expect(result.intent.status).toBe('SENT');
    expect(result.intent.providerMessageId).toBe('wamid.ok');
  });

  it('classifies Meta 400 as definite pre-handoff failure (FAILED, not ambiguous)', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(400, { error: { message: 'Invalid parameter' } }));
    await expect(sendOutbound({ ...base, idempotencyKey: 'bad-400' })).rejects.toMatchObject({ preHandoff: true, status: 400, retryable: false });
    const row = await sql.get<any>('SELECT status, last_error_code, provider_message_id FROM whatsapp_outbound_intents WHERE idempotency_key=?', ['bad-400']);
    expect(row.status).toBe('FAILED');
    expect(row.provider_message_id).toBeNull();
  });

  it('classifies HTTP 429 as definite pre-handoff retryable failure', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(429, { error: { message: 'Rate limit hit' } }));
    await expect(sendOutbound({ ...base, idempotencyKey: 'bad-429' })).rejects.toMatchObject({ preHandoff: true, status: 429, retryable: true });
    const row = await sql.get<any>('SELECT status FROM whatsapp_outbound_intents WHERE idempotency_key=?', ['bad-429']);
    expect(row.status).toBe('FAILED');
  });

  it('treats HTTP 5xx as uncertain outcome (AMBIGUOUS, no auto-retry)', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(503, { error: { message: 'Service unavailable' } }));
    const result = await sendOutbound({ ...base, idempotencyKey: 'ambig-503' });
    expect(result.sent).toBe(false);
    expect(result.ambiguous).toBe(true);
    expect(result.intent.status).toBe('AMBIGUOUS');

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { messages: [{ id: 'wamid.should-not-send' }] }));
    const second = await sendOutbound({ ...base, idempotencyKey: 'ambig-503' });
    expect(second.deduped).toBe(true);
    expect(second.ambiguous).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('treats network failure as uncertain outcome (AMBIGUOUS)', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    const result = await sendOutbound({ ...base, idempotencyKey: 'ambig-net' });
    expect(result.ambiguous).toBe(true);
    expect(result.intent.status).toBe('AMBIGUOUS');
  });

  it('treats timeout as uncertain outcome (AMBIGUOUS)', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      const signal = init?.signal as AbortSignal;
      signal.addEventListener('abort', () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })));
    }));
    const pending = sendOutbound({ ...base, idempotencyKey: 'ambig-timeout' });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pending;
    expect(result.ambiguous).toBe(true);
    expect(result.intent.status).toBe('AMBIGUOUS');
  });

  it('treats success response without message id as uncertain (AMBIGUOUS)', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { messages: [] }));
    const result = await sendOutbound({ ...base, idempotencyKey: 'ambig-noid' });
    expect(result.ambiguous).toBe(true);
    expect(result.intent.status).toBe('AMBIGUOUS');
  });

  it('treats unreadable 200 response as uncertain (AMBIGUOUS)', async () => {
    fetchMock.mockResolvedValueOnce(unreadableResponse(200));
    const result = await sendOutbound({ ...base, idempotencyKey: 'ambig-unreadable-200' });
    expect(result.ambiguous).toBe(true);
  });

  it('still reports definite 4xx when body is unreadable', async () => {
    fetchMock.mockResolvedValueOnce(unreadableResponse(400));
    await expect(sendOutbound({ ...base, idempotencyKey: 'bad-400-unreadable' })).rejects.toMatchObject({ preHandoff: true, status: 400 });
  });
});
