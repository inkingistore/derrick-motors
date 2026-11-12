// AI WhatsApp assistant — Meta WhatsApp Cloud API.
// Reuses the same AI brain as the website chat widget, but over WhatsApp.

import crypto from 'node:crypto';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';
import { employees } from '../db/employees';
import { whatsappConversations } from '../db/whatsapp-conversations';
import { sql } from '../db/connection';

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
export async function sendText(to: string, text: string, phoneNumberId?: string): Promise<any> {
  const senderId = (phoneNumberId || NUMBER_ID || '').trim();
  if (!senderId || !ACCESS_TOKEN) throw new Error('WhatsApp not configured');
  const res = await fetch(`https://graph.facebook.com/${WA_VERSION}/${senderId}/messages`, {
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

/**
 * Sends an approved WhatsApp template message.
 *
 * Used outside the 24-hour customer service window, where Meta only accepts
 * template messages (free-form text is rejected with 131047). `parameters` are
 * the body parameters the approved template expects; an empty array sends a
 * static template. Never falls back to free-form text.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function sendTemplate(
  to: string,
  templateName: string,
  language: string,
  parameters: string[] = [],
  phoneNumberId?: string,
): Promise<any> {
  const senderId = (phoneNumberId || NUMBER_ID || '').trim();
  if (!senderId || !ACCESS_TOKEN) throw new Error('WhatsApp not configured');
  const name = String(templateName || '').trim();
  if (!name) throw new Error('WhatsApp template name is required');
  const lang = String(language || 'en').trim() || 'en';
  const components = parameters.length
    ? [{ type: 'body', parameters: parameters.map((p) => ({ type: 'text', text: String(p) })) }]
    : undefined;
  const template: Record<string, unknown> = { name, language: { code: lang } };
  if (components) template.components = components;
  const res = await fetch(`https://graph.facebook.com/${WA_VERSION}/${senderId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ACCESS_TOKEN}` },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template,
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
  phoneNumberId?: string | null;
  employeeId?: number | null;
}

export async function handleStatusUpdates(body: unknown): Promise<void> {
  const payload = body as { entry?: Array<{ changes?: Array<{ value?: { statuses?: Array<{ id?: string; status?: string; timestamp?: string; recipient_id?: string; errors?: Array<{ code?: number; title?: string; message?: string }> }> } }> }> };
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      const statuses = change.value?.statuses;
      if (!Array.isArray(statuses)) continue;
      for (const status of statuses) {
        const id = String(status?.id || '').trim();
        if (!id) continue;
        const next = String(status?.status || '').toLowerCase();
        if (!['sent', 'delivered', 'read', 'failed'].includes(next)) continue;

        // Never move a more advanced status backwards.
        const existing = await sql.get<{ delivery_status: string }>('SELECT delivery_status FROM whatsapp_messages WHERE wamid=?', [id]);
        const rank: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 0 };
        const currentRank = rank[String(existing?.delivery_status || '').toLowerCase()] ?? -1;
        const nextRank = rank[next] ?? -1;
        if (existing && nextRank < currentRank && next !== 'failed') continue;

        const now = new Date().toISOString();
        const errorText = status.errors?.map((e) => e.message || e.title || String(e.code || '')).filter(Boolean).join('; ') || null;
        await sql.run('UPDATE whatsapp_messages SET delivery_status=? WHERE wamid=?', [next, id]);
        if (next === 'delivered') await sql.run('UPDATE vehicle_request_distributions SET status=?, delivered_at=COALESCE(delivered_at, ?) WHERE wamid=? AND status IN (?,?,?,?)', ['DELIVERED', now, id, 'SENT', 'QUEUED', 'PROCESSING', 'AMBIGUOUS']);
        if (next === 'read') await sql.run('UPDATE vehicle_request_distributions SET status=?, read_at=COALESCE(read_at, ?) WHERE wamid=?', ['READ', now, id]);
        if (next === 'failed') await sql.run('UPDATE vehicle_request_distributions SET status=?, error_message=COALESCE(error_message,?), failed_at=COALESCE(failed_at, ?) WHERE wamid=?', ['FAILED', errorText, now, id]);
      }
    }
  }
}

export async function handleWebhook(
  body: unknown,
  replyFn: (from: string, text: string, phoneNumberId?: any) => Promise<string>,
  intercept?: (from: string, text: string, phoneNumberId?: any) => Promise<string | null | undefined>
): Promise<WhatsAppResult[]> {
  const results: WhatsAppResult[] = [];
  const payload = body as { entry?: Array<{ changes?: Array<{ value?: { messages?: unknown[]; metadata?: { phone_number_id?: string } } }> }> };
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value;
      const messages = value?.messages;
      const phoneNumberId = (value?.metadata?.phone_number_id ? String(value.metadata.phone_number_id) : null) as any;
      const number = phoneNumberId ? await employeeWhatsAppNumbers.getByPhoneNumberId(phoneNumberId) : null;
      let employeeActive = true;
      if (number?.employeeId) {
        const employee = await employees.getById(number.employeeId);
        employeeActive = Boolean(employee && employee.status === 'active');
      }
      // Look up the conversation early so AI can be paused for human takeover.
      const conversation = await (async () => {
        if (!messages || !Array.isArray(messages) || !messages.length) return null;
        const first = messages[0] as { from?: string };
        const from = String(first?.from || '');
        if (!from) return null;
        return whatsappConversations.findOpen(from, phoneNumberId, number?.employeeId ?? null);
      })();
      if (Array.isArray(messages)) {
        for (const raw of messages) {
          const msg = raw as { id?: string; type?: string; from?: string; text?: { body?: string } };
          if (!msg || msg.type !== 'text') continue;
          const from = String(msg.from || '');
          const text = String((msg.text && msg.text.body) || '').trim();
          if (!from || !text) continue;
          const result: WhatsAppResult = { from, text, messageId: msg.id ? String(msg.id) : undefined, phoneNumberId, employeeId: number?.employeeId ?? null };
          if (!employeeActive) {
            result.error = 'Employee account suspended';
          } else if (conversation?.handlingMode === 'human') {
            result.error = 'Conversation is in human handling mode';
          } else {
            try {
              let reply: any = null;
              const pid = phoneNumberId as any;
              if (intercept) reply = await intercept(from, text, pid);
              if (reply === undefined) reply = await (replyFn as any)(from, text);
              if (reply) {
                const sent = await sendText(from, reply, phoneNumberId ?? undefined);
                result.reply = reply;
                const sentMessage = sent && Array.isArray(sent.messages) ? sent.messages[0] : null;
                if (sentMessage?.id) result.replyMessageId = String(sentMessage.id);
              }
            } catch (err) {
              console.error('[WhatsApp] message error:', (err as Error).message);
              result.error = (err as Error).message;
            }
          }
          results.push(result);
        }
      }
    }
  }
  return results;
}
