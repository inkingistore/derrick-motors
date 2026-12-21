import crypto from 'crypto';
import { whatsappOutboundIntents, safeErrorCode, type OutboundIntent } from '../db/whatsapp-outbound-intents';
import { activity } from '../db/activity';
import { readAccessToken, readNumberId, redactWhatsappSecrets, metaGraphBaseUrl, WhatsAppApiError, WhatsAppDeliveryOutcomeUnknownError } from './whatsapp';

const WA_VERSION = (process.env.WA_API_VERSION || '').trim() || 'v26.0';
function apiTimeoutMs(): number {
  const configured = Number(process.env.WA_API_TIMEOUT_MS || 15000);
  if (!Number.isFinite(configured) || configured < 1000) return 15000;
  return Math.min(Math.floor(configured), 30000);
}

/** Low-level Meta Graph API transport. Private to the outbound ledger. */
async function postWhatsAppMessage(senderId: string, payload: Record<string, unknown>, accessToken?: string): Promise<any> {
  const token = accessToken || readAccessToken();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), apiTimeoutMs());
  try {
    let res: Response;
    try {
      res = await fetch(`${metaGraphBaseUrl()}/${WA_VERSION}/${senderId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      const isTimeout = controller.signal.aborted || (err as any)?.name === 'AbortError';
      const reason = isTimeout
        ? 'Meta WhatsApp API request timed out'
        : redactWhatsappSecrets(`Meta WhatsApp API network failure: ${(err as Error)?.message || 'unknown network error'}`, token);
      throw new WhatsAppDeliveryOutcomeUnknownError(reason);
    }

    let data: any = null;
    try { data = await res.json(); } catch {
      if (res.ok || res.status >= 500) {
        throw new WhatsAppDeliveryOutcomeUnknownError(`Meta returned an unreadable response (HTTP ${res.status})`);
      }
    }
    if (!res.ok || (data && data.error)) {
      const message = redactWhatsappSecrets(data?.error?.message || `HTTP ${res.status}`, token);
      if (res.status >= 500) {
        throw new WhatsAppDeliveryOutcomeUnknownError(`Meta server response may have an uncertain delivery outcome: ${message}`);
      }
      throw new WhatsAppApiError(message, res.status, res.status === 429);
    }
    if (!data || !Array.isArray(data.messages) || !data.messages[0]?.id) {
      throw new WhatsAppDeliveryOutcomeUnknownError('Meta response did not contain a WhatsApp message ID');
    }
    return data;
  } finally {
    clearTimeout(timeout);
  }
}
import { normalizeWhatsAppPhone } from '../lib/whatsapp-phone';

export type OutboundSendKind = 'text' | 'template' | 'media';
export type OutboundSourceKind = 'inbound_ai_reply' | 'manual_text' | 'manual_template' | 'manual_media' | 'vehicle_distribution_text' | 'vehicle_distribution_template' | 'system';

export interface OutboundSendInput {
  idempotencyKey: string;
  sourceKind: OutboundSourceKind;
  sourceRef: string;
  conversationId?: number | null;
  phoneNumberId: string;
  employeeId?: number | null;
  toPhone: string;
  kind: OutboundSendKind;
  payload: Record<string, unknown>;
  accessToken?: string | null;
}

export interface OutboundSendResult {
  intent: OutboundIntent;
  providerResponse?: any;
  sent: boolean;
  ambiguous: boolean;
  deduped: boolean;
  errorMessage?: string;
}

function hashPayload(payload: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function getProviderMessageId(response: any): string | null {
  const id = response?.messages?.[0]?.id;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

function isDefinitePreHandoffError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '');
  if (/WhatsApp not configured|valid WhatsApp recipient|template name is required|A WhatsApp media id is required|Invalid WhatsApp template payload|WHATSAPP_OUTBOUND_INTENT_/i.test(msg)) return true;
  const status = Number((err as any)?.status || 0);
  // 4xx means Meta returned a definite rejection response (not accepted). 429 is rate-limited/rejected.
  if (status >= 400 && status < 500) return true;
  return false;
}

export async function sendOutbound(input: OutboundSendInput): Promise<OutboundSendResult> {
  const idempotencyKey = String(input.idempotencyKey || '').trim();
  if (!idempotencyKey) throw new Error('WHATSAPP_OUTBOUND_INTENT_IDEMPOTENCY_KEY_REQUIRED');
  const phoneNumberId = String(input.phoneNumberId || '').trim();
  if (!phoneNumberId || phoneNumberId.length > 64) throw new Error('WHATSAPP_OUTBOUND_INTENT_PHONE_NUMBER_ID_INVALID');
  const toPhone = normalizeWhatsAppPhone(input.toPhone);
  if (!toPhone) throw new Error('A valid WhatsApp recipient number is required');
  const sourceRef = String(input.sourceRef || '').trim() || idempotencyKey;
  const payloadHash = hashPayload({ kind: input.kind, phoneNumberId, toPhone, payload: input.payload });
  const payloadJson = JSON.stringify({ kind: input.kind, toPhone, phoneNumberId, payload: input.payload });

  const { intent, inserted } = await whatsappOutboundIntents.createOrGet({
    idempotencyKey,
    sourceKind: input.sourceKind,
    sourceRef,
    conversationId: input.conversationId ?? null,
    phoneNumberId,
    employeeId: input.employeeId ?? null,
    toPhone,
    messageKind: input.kind,
    payloadHash,
    payloadJson,
  });

  if (!inserted) {
    if (intent.status === 'SENT') return { intent, sent: true, ambiguous: false, deduped: true };
    if (intent.status === 'AMBIGUOUS' || intent.status === 'SENDING') return { intent, sent: false, ambiguous: true, deduped: true };
    if (intent.status === 'FAILED') return { intent, sent: false, ambiguous: false, deduped: true };
    // PENDING existing row: fall through to claim.
  }

  // Only PENDING can be claimed for send. AMBIGUOUS/SENT/SENDING are never auto-retried.
  const claimed = await whatsappOutboundIntents.claimSending(intent.id, intent.idempotencyKey);
  if (!claimed) {
    const latest = await whatsappOutboundIntents.getById(intent.id);
    const current = latest || intent;
    return { intent: current, sent: current.status === 'SENT', ambiguous: current.status === 'AMBIGUOUS' || current.status === 'SENDING', deduped: true };
  }

  const senderId = (phoneNumberId || readNumberId() || '').trim();
  const token = input.accessToken || readAccessToken() || '';
  let providerMessageId: string | null = null;
  let providerAccepted = false;
  try {
    // Build Meta payload at send time; provider call happens only after SENDING is durably recorded.
    const metaPayload: Record<string, unknown> = { messaging_product: 'whatsapp', to: toPhone, ...input.payload };
    const response = await postWhatsAppMessage(senderId, metaPayload, token);
    providerMessageId = getProviderMessageId(response);
    providerAccepted = true;
    const safeProviderEvidence = JSON.stringify({ id: providerMessageId, accepted: true });
    const marked = await whatsappOutboundIntents.markSent(intent.id, intent.idempotencyKey, providerMessageId, safeProviderEvidence);
    if (!marked) {
      // Meta accepted but local persistence did not confirm. Preserve provider evidence and force review.
      await whatsappOutboundIntents.markAmbiguous(intent.id, intent.idempotencyKey, 'LOCAL_MARK_SENT_FAILED_AFTER_PROVIDER_ACCEPT', providerMessageId).catch(() => {});
      const updated = await whatsappOutboundIntents.getById(intent.id);
      const ambiguousIntent = updated || { ...intent, status: 'AMBIGUOUS' as const, lastErrorCode: 'LOCAL_MARK_SENT_FAILED_AFTER_PROVIDER_ACCEPT', providerMessageId };
      await activity.log({ subjectType: 'whatsapp_outbound_intent', subjectId: intent.id, actor: 'system', action: 'whatsapp_outbound_ambiguous', detail: { idempotencyKey, sourceKind: input.sourceKind, sourceRef, phoneNumberId, code: 'LOCAL_MARK_SENT_FAILED_AFTER_PROVIDER_ACCEPT', providerMessageId } }).catch(() => {});
      return { intent: ambiguousIntent, providerResponse: { id: providerMessageId }, sent: false, ambiguous: true, deduped: false, errorMessage: 'Meta accepted the message but local send-state persistence failed; manual review required' };
    }
    const updated = await whatsappOutboundIntents.getById(intent.id);
    return { intent: updated || { ...intent, status: 'SENT', providerMessageId }, providerResponse: response, sent: true, ambiguous: false, deduped: false };
  } catch (err) {
    const code = safeErrorCode(err, 'WHATSAPP_SEND_FAILED');
    const rawMessage = String((err as any)?.message || code);
    if (!providerAccepted && isDefinitePreHandoffError(err)) {
      await whatsappOutboundIntents.markFailed(intent.id, intent.idempotencyKey, code).catch(() => {});
      const updated = await whatsappOutboundIntents.getById(intent.id);
      throw Object.assign(new Error(code), {
        outboundIntent: updated || intent,
        code,
        preHandoff: true,
        status: (err as any)?.status,
        retryable: (err as any)?.retryable,
      });
    }
    // Uncertain handoff (timeout/network/5xx/unknown) OR post-accept local persistence failure: at-most-once, never auto-retry.
    const ambiguousCode = providerAccepted ? 'LOCAL_PERSISTENCE_FAILED_AFTER_PROVIDER_ACCEPT' : code;
    await whatsappOutboundIntents.markAmbiguous(intent.id, intent.idempotencyKey, ambiguousCode, providerMessageId).catch(() => {});
    const updated = await whatsappOutboundIntents.getById(intent.id);
    const ambiguousIntent = updated || { ...intent, status: 'AMBIGUOUS' as const, lastErrorCode: ambiguousCode, providerMessageId };
    await activity.log({ subjectType: 'whatsapp_outbound_intent', subjectId: intent.id, actor: 'system', action: 'whatsapp_outbound_ambiguous', detail: { idempotencyKey, sourceKind: input.sourceKind, sourceRef, phoneNumberId, code: ambiguousCode, providerMessageId } }).catch(() => {});
    return { intent: ambiguousIntent, sent: false, ambiguous: true, deduped: false, errorMessage: rawMessage };
  }
}
