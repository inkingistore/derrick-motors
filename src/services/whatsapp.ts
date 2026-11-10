// AI WhatsApp assistant — Meta WhatsApp Cloud API.
// Reuses the same AI brain as the website chat widget, but over WhatsApp.

import crypto from 'node:crypto';

// eslint-disable-next-line prefer-const
const WA_VERSION = (process.env.WA_API_VERSION || '').trim() || 'v21.0';
const NUMBER_ID = (process.env.WA_PHONE_NUMBER_ID || '').trim();
const ACCESS_TOKEN = (process.env.WA_ACCESS_TOKEN || '').trim();
const VERIFY_TOKEN = (process.env.WA_VERIFY_TOKEN || '').trim();
/** Meta app secret, used only to authenticate inbound webhook deliveries. */
function appSecret(): string {
  return (process.env.WA_APP_SECRET || '').trim();
}

export function isConfigured(): boolean {
  return Boolean(NUMBER_ID && ACCESS_TOKEN && VERIFY_TOKEN);
}

export function missingConfig(): string[] {
  const missing: string[] = [];
  if (!NUMBER_ID) missing.push('WA_PHONE_NUMBER_ID');
  if (!ACCESS_TOKEN) missing.push('WA_ACCESS_TOKEN');
  if (!VERIFY_TOKEN) missing.push('WA_VERIFY_TOKEN');
  if (!appSecret()) missing.push('WA_APP_SECRET');
  return missing;
}

/** True when the webhook can authenticate Meta's `X-Hub-Signature-256` header. */
export function signatureConfigured(): boolean {
  return Boolean(appSecret());
}

/**
 * Verifies Meta's HMAC-SHA256 webhook signature over the *raw* request bytes.
 *
 * Without this check anyone who learns the webhook URL could POST fabricated
 * messages, each of which would start an AI reply and send a WhatsApp message.
 * Returns false (never throws) for a missing/short/malformed header.
 */
export function verifySignature(rawBody: Buffer | undefined, header: unknown): boolean {
  const secret = appSecret();
  if (!secret || !rawBody || !rawBody.length) return false;
  const provided = String(header || '').trim();
  if (!provided.toLowerCase().startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided.slice(7).toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Meta's webhook verification: GET /webhook?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
export function handleVerification(query: Record<string, unknown>): string | null {
  if (query['hub.mode'] === 'subscribe' && query['hub.verify_token'] === VERIFY_TOKEN) {
    return String(query['hub.challenge'] || '');
  }
  return null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function sendText(to: string, text: string): Promise<any> {
  if (!isConfigured()) throw new Error('WhatsApp not configured');
  const res = await fetch(`https://graph.facebook.com/${WA_VERSION}/${NUMBER_ID}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ACCESS_TOKEN}`,
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'text',
      text: { body: text, preview_url: false },
    }),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: any = await res.json().catch(() => null);
  if (!res.ok || (data && data.error)) {
    const msg = data && data.error ? data.error.message : `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

export interface WhatsAppResult {
  from: string;
  text: string;
  reply?: string;
  error?: string;
  messageId?: string;
  replyMessageId?: string;
}

export async function handleWebhook(body: unknown, replyFn: (from: string, text: string) => Promise<string>): Promise<WhatsAppResult[]> {
  const results: WhatsAppResult[] = [];
  const payload = body as { entry?: Array<{ changes?: Array<{ value?: { messages?: unknown[] } }> }> };
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      const messages = change.value?.messages;
      if (!Array.isArray(messages)) continue;
      for (const raw of messages) {
        const msg = raw as { id?: string; type?: string; from?: string; text?: { body?: string } };
        if (!msg || msg.type !== 'text') continue;
        const from = String(msg.from || '');
        const text = String((msg.text && msg.text.body) || '').trim();
        if (!from || !text) continue;
        const result: WhatsAppResult = { from, text, messageId: msg.id ? String(msg.id) : undefined };
        try {
          const reply = await replyFn(from, text);
          if (reply) {
            const sent = await sendText(from, reply);
            result.reply = reply;
            const sentMessage = sent && Array.isArray(sent.messages) ? sent.messages[0] : null;
            if (sentMessage?.id) result.replyMessageId = String(sentMessage.id);
          }
        } catch (err) {
          console.error('[WhatsApp] message error:', (err as Error).message);
          result.error = (err as Error).message;
        }
        results.push(result);
      }
    }
  }
  return results;
}
