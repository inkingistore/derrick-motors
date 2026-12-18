// AI WhatsApp assistant — Meta WhatsApp Cloud API.
// Reuses the same AI brain as the website chat widget, but over WhatsApp.

import crypto from 'node:crypto';
import { employeeWhatsAppNumbers, isNumberReadyForCloudApi } from '../db/employee-whatsapp-numbers';
import { whatsappConversations } from '../db/whatsapp-conversations';
import { whatsappInbox } from '../db/whatsapp-inbox';
import { whatsappManualSends } from '../db/whatsapp-manual-sends';
import { sql } from '../db/connection';
import { publishWhatsAppInboxEvent } from '../lib/whatsapp-broadcast';
import { normalizeWhatsAppPhone } from '../lib/whatsapp-phone';

// eslint-disable-next-line prefer-const
const WA_VERSION = (process.env.WA_API_VERSION || '').trim() || 'v26.0';
function readNumberId(): string { return (process.env.WA_PHONE_NUMBER_ID || '').trim(); }
function readAccessToken(): string { return (process.env.WA_ACCESS_TOKEN || '').trim(); }
function readVerifyToken(): string { return (process.env.WA_VERIFY_TOKEN || '').trim(); }
/** Meta app secret, used only to authenticate inbound webhook deliveries. */
function appSecret(): string {
  return (process.env.WA_APP_SECRET || '').trim();
}

/** True when the legacy single-token setup is available for controlled migration fallback. */
export function globalAccessTokenConfigured(): boolean {
  return readAccessToken().length > 0;
}

/** Backend-only compatibility token for D8 fallback. Never log or return it. */
export function compatibilityAccessToken(): string {
  return readAccessToken();
}

/** Configured single-number fallback ID. Never used to rewrite a conversation's number. */
export function globalPhoneNumberId(): string {
  return readNumberId();
}

/**
 * Last line of defence against secrets leaking into logs or API responses.
 * Both the global token and the per-number token passed to a call are scrubbed,
 * along with the app secret and common `access_token`/`client_secret` patterns.
 */
export function redactWhatsappSecrets(value: unknown, token?: string | null): string {
  let out = value instanceof Error ? (value.message || value.name) : String(value ?? '');
  const secrets = [readAccessToken(), token, appSecret()].filter(
    (secret): secret is string => typeof secret === 'string' && secret.trim().length >= 6,
  );
  for (const secret of secrets) out = out.split(secret).join('[REDACTED]');
  out = out.replace(
    /(access_token|client_secret|appsecret_proof|authorization\s*[:=]\s*bearer)\s*[=:]\s*[^\s&,"'}]+/gi,
    '$1=[REDACTED]',
  );
  return out;
}

/** A request may have reached Meta even though no response was received. */
export class WhatsAppDeliveryOutcomeUnknownError extends Error {
  readonly code = 'WHATSAPP_DELIVERY_OUTCOME_UNKNOWN';
  constructor(message = 'WhatsApp delivery outcome is unknown') {
    super(message);
    this.name = 'WhatsAppDeliveryOutcomeUnknownError';
  }
}

/** Meta explicitly rejected the request; retry only when `retryable` is true. */
export class WhatsAppApiError extends Error {
  constructor(message: string, readonly status: number, readonly retryable = false) {
    super(message);
    this.name = 'WhatsAppApiError';
  }
}

function apiTimeoutMs(): number {
  const configured = Number(process.env.WA_API_TIMEOUT_MS || 15000);
  if (!Number.isFinite(configured) || configured < 1000) return 15000;
  return Math.min(Math.floor(configured), 30000);
}

/**
 * Base origin for the Meta Graph API.
 *
 * Production must use Meta's host. Outside production a loopback HTTP mock is
 * allowed so the complete route → service → database pipeline can be exercised
 * without a real Meta call or a real message. Read per call so a test can start
 * its mock before the first request.
 */
export function metaGraphBaseUrl(): string {
  const raw = (process.env.WA_GRAPH_BASE_URL || 'https://graph.facebook.com').trim().replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('WA_GRAPH_BASE_URL is not a valid URL');
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('WA_GRAPH_BASE_URL must be an origin without a path, query or credentials');
  }
  const origin = url.origin;
  if (origin === 'https://graph.facebook.com') return origin;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('WA_GRAPH_BASE_URL must be https://graph.facebook.com in production');
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]' || url.hostname === '::1';
  if (!loopback || url.protocol !== 'http:') {
    throw new Error('WA_GRAPH_BASE_URL may only point to a loopback HTTP mock outside production');
  }
  return origin;
}

export interface MetaWhatsAppTemplate {
  id?: string;
  name: string;
  language: string;
  status: string;
  category?: string;
  parameter_format?: string;
  components?: Array<{ type?: string; text?: string; format?: string }>;
}

export interface MetaWhatsAppPhoneNumber {
  id: string;
  display_phone_number?: string;
  verified_name?: string;
  quality_rating?: string;
  platform_type?: string;
}

/** Verify a registered Phone Number ID against the Meta account token. */
export async function verifyMetaPhoneNumber(phoneNumberId: string): Promise<MetaWhatsAppPhoneNumber> {
  if (!readAccessToken()) throw new Error('WA_ACCESS_TOKEN is not configured');
  if (!/^\d{5,30}$/.test(String(phoneNumberId || ''))) throw new Error('Invalid Meta Phone Number ID');
  const url = new URL(`${metaGraphBaseUrl()}/${WA_VERSION}/${phoneNumberId}`);
  url.searchParams.set('fields', 'id,display_phone_number,verified_name,quality_rating,platform_type');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), apiTimeoutMs());
  try {
    const response = await fetch(url.toString(), { headers: { Authorization: `Bearer ${readAccessToken()}` }, signal: controller.signal });
    let data: any;
    try { data = await response.json(); } catch { throw new Error(`Meta phone verification returned unreadable JSON (HTTP ${response.status})`); }
    if (!response.ok || data?.error) throw new Error(data?.error?.message || `Meta phone verification failed (HTTP ${response.status})`);
    if (String(data?.id || '') !== phoneNumberId) throw new Error('Meta returned a different Phone Number ID');
    return data as MetaWhatsAppPhoneNumber;
  } catch (err) {
    if (controller.signal.aborted) throw new Error('Meta phone verification timed out');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

/** Read-only Meta lookup for the WABA that owns a Phone Number ID. */
export async function fetchMetaWabaId(phoneNumberId: string): Promise<string> {
  if (!readAccessToken()) throw new Error('WA_ACCESS_TOKEN is not configured');
  if (!/^\d{5,30}$/.test(String(phoneNumberId || ''))) throw new Error('Invalid Meta Phone Number ID');
  const url = new URL(`${metaGraphBaseUrl()}/${WA_VERSION}/${phoneNumberId}`);
  url.searchParams.set('fields', 'whatsapp_business_account');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), apiTimeoutMs());
  try {
    const response = await fetch(url.toString(), { headers: { Authorization: `Bearer ${readAccessToken()}` }, signal: controller.signal });
    let data: any;
    try { data = await response.json(); } catch { throw new Error(`Meta WABA lookup returned unreadable JSON (HTTP ${response.status})`); }
    if (!response.ok || data?.error) throw new Error(data?.error?.message || `Meta WABA lookup failed (HTTP ${response.status})`);
    const wabaId = String(data?.whatsapp_business_account?.id || '').trim();
    if (!/^\d{5,30}$/.test(wabaId)) throw new Error('Meta did not return a valid WhatsApp Business Account ID');
    return wabaId;
  } catch (err) {
    if (controller.signal.aborted) throw new Error('Meta WABA lookup timed out');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Register a phone number for the WhatsApp Cloud API.
 *
 * Meta's manual registration endpoint takes the 6-digit PIN the number owner
 * received during code verification. This is the step that makes a verified
 * number usable for Cloud API sends; the local registry records it via
 * `employeeWhatsAppNumbers.markCloudApiRegistered`.
 */
export async function registerWhatsAppNumber(input: { phoneNumberId: string; pin: string; accessToken?: string }): Promise<void> {
  const token = String(input.accessToken || readAccessToken() || '').trim();
  if (!token) throw new Error('WA_ACCESS_TOKEN is not configured');
  if (!/^\d{5,30}$/.test(String(input.phoneNumberId || ''))) throw new Error('Invalid Meta Phone Number ID');
  if (!/^\d{6}$/.test(String(input.pin || ''))) throw new Error('A 6-digit registration PIN is required');
  const url = new URL(`${metaGraphBaseUrl()}/${WA_VERSION}/${input.phoneNumberId}/register`);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), apiTimeoutMs());
  try {
    const response = await fetch(url.toString(), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', pin: input.pin }),
      signal: controller.signal,
    });
    let data: any;
    try { data = await response.json(); } catch { throw new Error(`Meta number registration returned unreadable JSON (HTTP ${response.status})`); }
    if (!response.ok || data?.error) throw new WhatsAppApiError(data?.error?.message || `Meta number registration failed (HTTP ${response.status})`, response.status, response.status === 429);
  } catch (err) {
    if (controller.signal.aborted) throw new Error('WhatsApp number registration timed out');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

export async function exchangeEmbeddedSignupTokenCode(input: { code: string; appId?: string; appSecret?: string }): Promise<{ access_token: string; token_type?: string }> {
  const code = String(input.code || '').trim();
  if (!code) throw new Error('Embedded Signup token code is required');
  const clientId = String(input.appId || process.env.WA_APP_ID || '').trim();
  if (!clientId) throw new Error('Embedded Signup requires WA_APP_ID');
  const clientSecret = String(input.appSecret || process.env.WA_APP_SECRET || '').trim();
  if (!clientSecret) throw new Error('Embedded Signup requires WA_APP_SECRET');
  const url = new URL(`${metaGraphBaseUrl()}/${WA_VERSION}/oauth/access_token`);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('client_secret', clientSecret);
  url.searchParams.set('code', code);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), apiTimeoutMs());
  try {
    const response = await fetch(url.toString(), { method: 'GET', signal: controller.signal });
    let data: any;
    try { data = await response.json(); } catch { throw new Error(`Meta OAuth token exchange returned unreadable JSON (HTTP ${response.status})`); }
    if (!response.ok || data?.error) throw new Error(data?.error?.message || `Meta OAuth token exchange failed (HTTP ${response.status})`);
    if (!data?.access_token) throw new Error('Meta OAuth token exchange did not return an access token');
    return { access_token: String(data.access_token), token_type: data?.token_type ? String(data.token_type) : undefined };
  } catch (err) {
    if (controller.signal.aborted) throw new Error('Meta OAuth token exchange timed out');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

export async function subscribeWhatsAppBusinessAccountToApp(input: { wabaId: string; accessToken: string }): Promise<any> {
  const wabaId = String(input.wabaId || '').trim();
  const accessToken = String(input.accessToken || '').trim();
  if (!/^\d{5,30}$/.test(wabaId)) throw new Error('Invalid WhatsApp Business Account ID');
  if (!accessToken) throw new Error('A Meta access token is required to subscribe the WABA app');
  const url = new URL(`${metaGraphBaseUrl()}/${WA_VERSION}/${wabaId}/subscribed_apps`);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), apiTimeoutMs());
  try {
    const response = await fetch(url.toString(), {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: controller.signal,
    });
    let data: any;
    try { data = await response.json(); } catch { throw new Error(`Meta WABA subscription returned unreadable JSON (HTTP ${response.status})`); }
    if (!response.ok || data?.error) throw new Error(data?.error?.message || `Meta WABA subscription failed (HTTP ${response.status})`);
    return data;
  } catch (err) {
    if (controller.signal.aborted) throw new Error('Meta WABA subscription timed out');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

export type WhatsAppAccountUpdateEvent = {
  event: string;
  wabaId: string | null;
  phoneNumberId: string | null;
  raw: any;
};

export function extractWhatsAppAccountUpdateEvents(payload: any): WhatsAppAccountUpdateEvent[] {
  const out: WhatsAppAccountUpdateEvent[] = [];
  const entries = Array.isArray(payload?.entry) ? payload.entry : [];
  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const value = change?.value && typeof change.value === 'object' ? change.value : null;
      const field = typeof change?.field === 'string' ? change.field : '';
      const event = typeof value?.event === 'string' ? value.event.trim() : '';
      const hasWabaInfo = value?.waba_info != null && typeof value.waba_info === 'object';
      const isAccountUpdate = field === 'account_update' || (Boolean(event) && hasWabaInfo);
      if (!isAccountUpdate || !event) continue;
      const wabaId = value?.waba_info?.waba_id != null ? String(value.waba_info.waba_id) : (entry?.id != null ? String(entry.id) : null);
      const phoneNumberId = value?.phone_number_id != null ? String(value.phone_number_id) : (value?.display_phone_number != null ? String(value.display_phone_number) : null);
      out.push({ event, wabaId, phoneNumberId, raw: value });
    }
  }
  return out;
}

export function parseWhatsAppAccountUpdateWebhook(payload: any): WhatsAppAccountUpdateEvent[] {
  return extractWhatsAppAccountUpdateEvents(payload);
}

/** Read-only check of apps subscribed to a WABA. */
export async function fetchMetaSubscribedApps(wabaId: string): Promise<any> {
  if (!readAccessToken()) throw new Error('WA_ACCESS_TOKEN is not configured');
  if (!/^\d{5,30}$/.test(String(wabaId || ''))) throw new Error('Invalid WhatsApp Business Account ID');
  const url = new URL(`${metaGraphBaseUrl()}/${WA_VERSION}/${wabaId}/subscribed_apps`);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), apiTimeoutMs());
  try {
    const response = await fetch(url.toString(), { headers: { Authorization: `Bearer ${readAccessToken()}` }, signal: controller.signal });
    let data: any;
    try { data = await response.json(); } catch { throw new Error(`Meta subscribed apps returned unreadable JSON (HTTP ${response.status})`); }
    if (!response.ok || data?.error) throw new Error(data?.error?.message || `Meta subscribed apps lookup failed (HTTP ${response.status})`);
    return data;
  } catch (err) {
    if (controller.signal.aborted) throw new Error('Meta subscribed apps lookup timed out');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}
async function metaGetJson(path: string, authorization: string): Promise<any> {
  const url = new URL(`${metaGraphBaseUrl()}/${WA_VERSION}${path}`);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), apiTimeoutMs());
  try {
    const response = await fetch(url.toString(), { headers: { Authorization: `Bearer ${authorization}` }, signal: controller.signal });
    let data: any;
    try { data = await response.json(); } catch { throw new Error(`Meta returned unreadable JSON (HTTP ${response.status})`); }
    if (!response.ok || data?.error) throw new Error(data?.error?.message || `Meta returned HTTP ${response.status}`);
    return data;
  } catch (err) {
    if (controller.signal.aborted) throw new Error('Meta request timed out');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Read-only diagnostic for the app-level webhook configuration.
 *
 * A WABA can be subscribed to an app that is not the app whose token/secret the
 * CRM uses. That looks exactly like "the webhook is fine but no messages
 * arrive", so this reports every candidate app ID, the app-token subscription
 * result for each, and the token's own app. It never returns the token or secret.
 */
export async function fetchMetaWebhookDiagnostics(wabaId: string | null): Promise<any> {
  if (!readAccessToken()) throw new Error('WA_ACCESS_TOKEN is not configured');
  const errors: Record<string, string> = {};
  let tokenApp: any = null;
  try { tokenApp = await metaGetJson('/app?fields=id,name,link,app_type', readAccessToken()); }
  catch (err) { errors.tokenApp = (err as Error).message; }

  let subscribedApps: any = null;
  let subscribedAppId: string | null = null;
  if (wabaId) {
    try {
      subscribedApps = await fetchMetaSubscribedApps(wabaId);
      const first = Array.isArray(subscribedApps?.data) ? subscribedApps.data[0] : null;
      subscribedAppId = String(first?.whatsapp_business_api_data?.id || first?.id || '').trim() || null;
    } catch (err) {
      errors.subscribedApps = (err as Error).message;
    }
  }

  const appIdFromEnv = (process.env.WA_APP_ID || '').trim() || null;
  const candidateAppIds = [...new Set([appIdFromEnv, subscribedAppId, tokenApp?.id].filter(Boolean).map(String))];
  const secret = appSecret();
  const subscriptionAttempts: Array<{ appId: string; ok: boolean; data?: any; error?: string }> = [];
  const tokenDebugAttempts: Array<{ appId: string; ok: boolean; data?: any; error?: string }> = [];

  for (const appId of candidateAppIds) {
    if (!secret) {
      subscriptionAttempts.push({ appId, ok: false, error: 'WA_APP_SECRET is not configured' });
      continue;
    }
    try {
      subscriptionAttempts.push({ appId, ok: true, data: await metaGetJson(`/${appId}/subscriptions`, `${appId}|${secret}`) });
    } catch (err) {
      subscriptionAttempts.push({ appId, ok: false, error: (err as Error).message });
    }
    try {
      tokenDebugAttempts.push({
        appId,
        ok: true,
        data: await metaGetJson(`/debug_token?input_token=${encodeURIComponent(readAccessToken())}`, `${appId}|${secret}`)
      });
    } catch (err) {
      tokenDebugAttempts.push({ appId, ok: false, error: (err as Error).message });
    }
  }

  return {
    wabaId: wabaId || null,
    tokenApp,
    subscribedApps,
    subscribedAppId,
    appIdFromEnv,
    candidateAppIds,
    subscriptionAttempts,
    tokenDebugAttempts,
    errors
  };
}

export async function fetchMetaMessageTemplates(wabaId: string): Promise<MetaWhatsAppTemplate[]> {
  if (!readAccessToken()) throw new Error('WA_ACCESS_TOKEN is not configured');
  if (!/^\d{5,30}$/.test(String(wabaId || ''))) throw new Error('Invalid WhatsApp Business Account ID');
  let url = new URL(`${metaGraphBaseUrl()}/${WA_VERSION}/${wabaId}/message_templates`);
  url.searchParams.set('fields', 'name,language,status,category,components');
  url.searchParams.set('limit', '100');
  const templates: MetaWhatsAppTemplate[] = [];
  const seen = new Set<string>();
  while (url) {
    if (url.origin !== metaGraphBaseUrl() || seen.has(url.toString())) throw new Error('Meta returned an invalid template pagination URL');
    seen.add(url.toString());
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), apiTimeoutMs());
    let data: any;
    try {
      const response = await fetch(url.toString(), { headers: { Authorization: `Bearer ${readAccessToken()}` }, signal: controller.signal });
      try { data = await response.json(); } catch { throw new Error(`Meta template sync returned unreadable JSON (HTTP ${response.status})`); }
      if (!response.ok || data?.error) throw new Error(data?.error?.message || `Meta template sync failed (HTTP ${response.status})`);
    } catch (err) {
      if (controller.signal.aborted) throw new Error('Meta template sync timed out');
      throw err;
    } finally {
      clearTimeout(timeout);
    }
    if (Array.isArray(data?.data)) templates.push(...data.data);
    const next = data?.paging?.next;
    if (next) {
      const nextUrl = new URL(String(next));
      if (nextUrl.origin !== metaGraphBaseUrl()) throw new Error('Meta returned an unsafe pagination URL');
      nextUrl.searchParams.delete('access_token');
      url = nextUrl;
    } else {
      break;
    }
    if (templates.length > 5000) throw new Error('Meta template sync exceeded the safety limit of 5000 templates');
  }
  return templates;
}

async function postWhatsAppMessage(senderId: string, payload: Record<string, unknown>, accessToken?: string): Promise<any> {
  const token = accessToken || readAccessToken();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), apiTimeoutMs());
  try {
    let res: Response;
    try {
      res = await fetch(`${metaGraphBaseUrl()}/${WA_VERSION}/${senderId}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      const reason = controller.signal.aborted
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

export function isConfigured(): boolean {
  // Multi-number deployments resolve the sender from phone_number_id on each
  // conversation/request. WA_PHONE_readNumberId() is only a single-number fallback.
  return Boolean(readAccessToken() && readVerifyToken());
}

export function missingConfig(): string[] {
  const missing: string[] = [];
  if (!readAccessToken()) missing.push('WA_ACCESS_TOKEN');
  if (!readVerifyToken()) missing.push('WA_readVerifyToken()');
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
  if (query['hub.mode'] === 'subscribe' && query['hub.verify_token'] === readVerifyToken()) {
    return String(query['hub.challenge'] || '');
  }
  return null;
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
  replyToWamid?: string | null,
  accessToken?: string,
): Promise<any> {
  const senderId = (phoneNumberId || readNumberId() || '').trim();
  const recipient = normalizeWhatsAppPhone(to);
  if (!senderId || !(accessToken || readAccessToken())) throw new Error('WhatsApp not configured');
  if (!recipient) throw new Error('A valid WhatsApp recipient number is required');
  const name = String(templateName || '').trim();
  if (!name) throw new Error('WhatsApp template name is required');
  const lang = String(language || 'en').trim() || 'en';
  const components = parameters.length
    ? [{ type: 'body', parameters: parameters.map((p) => ({ type: 'text', text: String(p) })) }]
    : undefined;
  const template: Record<string, unknown> = { name, language: { code: lang } };
  if (components) template.components = components;
  const payload: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    to: recipient,
    type: 'template',
    template,
  };
  if (replyToWamid) payload.context = { message_id: String(replyToWamid) };
  return postWhatsAppMessage(senderId, payload, accessToken);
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

export type WhatsAppOutboundMediaType = 'image' | 'document' | 'audio';

export interface WhatsAppMediaMeta {
  id: string;
  url: string;
  mimeType?: string;
  sha256?: string;
  fileSize?: number;
}

function assertConfiguredSender(senderId: string, token?: string) {
  if (!senderId || !(token || readAccessToken())) throw new Error('WhatsApp not configured');
}

export async function getMediaMetadata(mediaId: string, accessToken?: string): Promise<WhatsAppMediaMeta> {
  const token = accessToken || readAccessToken();
  if (!token) throw new Error('WA_ACCESS_TOKEN is not configured');
  const id = String(mediaId || '').trim();
  if (!/^[A-Za-z0-9._-]{5,200}$/.test(id)) throw new Error('Invalid media id');
  const url = new URL(`${metaGraphBaseUrl()}/${WA_VERSION}/${id}`);
  url.searchParams.set('fields', 'id,url,mime_type,sha256,file_size');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), apiTimeoutMs());
  try {
    const response = await fetch(url.toString(), { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
    let data: any;
    try { data = await response.json(); } catch { throw new Error(`Meta media lookup returned unreadable JSON (HTTP ${response.status})`); }
    if (!response.ok || data?.error) throw new Error(redactWhatsappSecrets(data?.error?.message || `Meta media lookup failed (HTTP ${response.status})`, token));
    if (!data?.url) throw new Error('Meta media lookup did not return a download URL');
    return {
      id: String(data.id || id),
      url: String(data.url),
      mimeType: data.mime_type ? String(data.mime_type) : undefined,
      sha256: data.sha256 ? String(data.sha256) : undefined,
      fileSize: data.file_size !== undefined && data.file_size !== null ? Number(data.file_size) : undefined,
    };
  } catch (err) {
    if (controller.signal.aborted) throw new Error('Meta media lookup timed out');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

export async function downloadMedia(mediaUrl: string, accessToken?: string): Promise<Buffer> {
  const token = accessToken || readAccessToken();
  if (!token) throw new Error('WA_ACCESS_TOKEN is not configured');
  const parsed = new URL(String(mediaUrl || ''));
  const base = new URL(metaGraphBaseUrl());
  const allowedHost = parsed.protocol === base.protocol && (parsed.hostname === base.hostname || parsed.hostname.endsWith('.whatsapp.net') || parsed.hostname.endsWith('.facebook.com'));
  if (!allowedHost) throw new Error('Media URL host is not allowed');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(apiTimeoutMs(), 30000));
  try {
    const response = await fetch(parsed.toString(), { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
    if (!response.ok) throw new Error(`Media download failed (HTTP ${response.status})`);
    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  } catch (err) {
    if (controller.signal.aborted) throw new Error('Media download timed out');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

export async function uploadMedia(input: { phoneNumberId?: string; buffer: Buffer; mimeType: string; filename: string; accessToken?: string }): Promise<{ id: string }> {
  const senderId = (input.phoneNumberId || readNumberId() || '').trim();
  const token = input.accessToken || readAccessToken();
  assertConfiguredSender(senderId, token);
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', input.mimeType);
  const bytes = Uint8Array.from(input.buffer);
  const blob = new Blob([bytes], { type: input.mimeType });
  form.append('file', blob, input.filename || 'upload');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(apiTimeoutMs(), 30000));
  try {
    const response = await fetch(`${metaGraphBaseUrl()}/${WA_VERSION}/${senderId}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      signal: controller.signal,
    });
    let data: any;
    try { data = await response.json(); } catch { throw new Error(`Meta media upload returned unreadable JSON (HTTP ${response.status})`); }
    if (!response.ok || data?.error || !data?.id) {
      throw new WhatsAppApiError(redactWhatsappSecrets(data?.error?.message || `Meta media upload failed (HTTP ${response.status})`, token), response.status, response.status === 429);
    }
    return { id: String(data.id) };
  } catch (err) {
    if (controller.signal.aborted) throw new WhatsAppDeliveryOutcomeUnknownError('Meta media upload timed out');
    if (err instanceof WhatsAppApiError) throw err;
    if (err instanceof WhatsAppDeliveryOutcomeUnknownError) throw err;
    throw new WhatsAppDeliveryOutcomeUnknownError(redactWhatsappSecrets(`Meta media upload failed: ${(err as Error).message}`, token));
  } finally {
    clearTimeout(timeout);
  }
}

export async function sendMedia(input: {
  to: string;
  phoneNumberId?: string;
  mediaType: WhatsAppOutboundMediaType;
  mediaId: string;
  caption?: string;
  filename?: string;
  replyToWamid?: string | null;
  accessToken?: string;
}): Promise<any> {
  const senderId = (input.phoneNumberId || readNumberId() || '').trim();
  const recipient = normalizeWhatsAppPhone(input.to);
  if (!senderId || !(input.accessToken || readAccessToken())) throw new Error('WhatsApp not configured');
  if (!recipient) throw new Error('A valid WhatsApp recipient number is required');
  const mediaId = String(input.mediaId || '').trim();
  if (!mediaId) throw new Error('A WhatsApp media id is required');
  const payload: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    to: recipient,
    type: input.mediaType,
  };
  if (input.replyToWamid) payload.context = { message_id: String(input.replyToWamid) };
  if (input.mediaType === 'image') {
    payload.image = { id: mediaId, ...(input.caption ? { caption: String(input.caption) } : {}) };
  } else if (input.mediaType === 'audio') {
    payload.audio = { id: mediaId };
  } else {
    payload.document = { id: mediaId, ...(input.caption ? { caption: String(input.caption) } : {}), ...(input.filename ? { filename: String(input.filename) } : {}) };
  }
  return postWhatsAppMessage(senderId, payload, input.accessToken);
}

export async function sendText(to: string, text: string, phoneNumberId?: string, replyToWamid?: string | null, accessToken?: string): Promise<any> {
  const senderId = (phoneNumberId || readNumberId() || '').trim();
  const recipient = normalizeWhatsAppPhone(to);
  if (!senderId || !(accessToken || readAccessToken())) throw new Error('WhatsApp not configured');
  if (!recipient) throw new Error('A valid WhatsApp recipient number is required');
  const payload: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    to: recipient,
    type: 'text',
    text: { body: text, preview_url: false },
  };
  if (replyToWamid) payload.context = { message_id: String(replyToWamid) };
  return postWhatsAppMessage(senderId, payload, accessToken);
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
        const existing = await sql.get<{ delivery_status: string; conversation_id: number | null }>('SELECT delivery_status, conversation_id FROM whatsapp_messages WHERE wamid=?', [id]);
        const rank: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 0 };
        const currentRank = rank[String(existing?.delivery_status || '').toLowerCase()] ?? -1;
        const nextRank = rank[next] ?? -1;
        if (existing && nextRank < currentRank) continue;

        const now = new Date().toISOString();
        const errorText = status.errors?.map((e) => e.message || e.title || String(e.code || '')).filter(Boolean).join('; ') || null;
        await sql.run('UPDATE whatsapp_messages SET delivery_status=? WHERE wamid=?', [next, id]);
        const manualSend = await whatsappManualSends.reconcileByWamid(id, next, errorText);
        let conversationId = existing?.conversation_id === null || existing?.conversation_id === undefined
          ? null
          : Number(existing.conversation_id);
        if (manualSend) {
          let stored: Record<string, unknown> = {};
          try { stored = JSON.parse(manualSend.payload) as Record<string, unknown>; } catch { /* keep a safe fallback body */ }
          const body = String(stored.body || (stored.name ? `Template ${stored.name} (${stored.language || 'en'})` : 'WhatsApp message'));
          await whatsappInbox.record({
            wamid: id, phone: manualSend.recipientPhone, direction: 'outbound',
            messageType: manualSend.messageType, body, status: next,
            phoneNumberId: manualSend.phoneNumberId, employeeId: manualSend.employeeId,
            conversationId: manualSend.conversationId,
          });
          conversationId = manualSend.conversationId ?? conversationId;
        }
        if (conversationId) {
          await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'status', conversationId });
        }
        if (next === 'delivered') await sql.run('UPDATE vehicle_request_distributions SET status=?, delivered_at=COALESCE(delivered_at, ?) WHERE wamid=? AND status IN (?,?,?,?)', ['DELIVERED', now, id, 'SENT', 'QUEUED', 'PROCESSING', 'AMBIGUOUS']);
        if (next === 'read') await sql.run('UPDATE vehicle_request_distributions SET status=?, read_at=COALESCE(read_at, ?) WHERE wamid=?', ['READ', now, id]);
        if (next === 'failed') await sql.run("UPDATE vehicle_request_distributions SET status=?, error_message=COALESCE(error_message,?), failed_at=COALESCE(failed_at, ?) WHERE wamid=? AND status IN ('SENT','QUEUED','PROCESSING','AMBIGUOUS')", ['FAILED', errorText, now, id]);
      }
    }
  }
}

export async function handleWebhook(
  body: unknown,
  replyFn: (from: string, text: string, phoneNumberId?: any) => Promise<string>,
  intercept?: (from: string, text: string, phoneNumberId?: any) => Promise<string | null | undefined>,
  tokenFn?: (phoneNumberId?: any) => Promise<string | null>
): Promise<WhatsAppResult[]> {
  const results: WhatsAppResult[] = [];
  const payload = body as { entry?: Array<{ changes?: Array<{ value?: { messages?: unknown[]; metadata?: { phone_number_id?: string } } }> }> };
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value;
      const messages = value?.messages;
      const phoneNumberId = (value?.metadata?.phone_number_id ? String(value.metadata.phone_number_id) : null) as any;
      const number = phoneNumberId ? await employeeWhatsAppNumbers.getByPhoneNumberId(phoneNumberId) : null;
      const numberActive = number ? isNumberReadyForCloudApi(number) : false;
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
          try {
            // STOP/START consent keywords are processed before outbound-number
            // eligibility checks so opt-out can never be blocked by config.
            let reply: any = null;
            const pid = phoneNumberId as any;
            if (intercept) reply = await intercept(from, text, pid);
            if (reply === undefined) reply = null;
            if (!numberActive) {
              // Consent changes and broker applications may already have been
              // persisted by the interceptor, but never attempt an outbound
              // reply from an unverified/disconnected business number.
              result.error = 'WhatsApp number is not connected';
            } else if (!reply && conversation?.handlingMode === 'human') {
              result.error = 'Conversation is in human handling mode';
            } else {
              if (!reply) reply = await replyFn(from, text, phoneNumberId);
              if (reply) {
                const token = tokenFn ? await tokenFn(phoneNumberId) : null;
                if (!token) throw new Error('This WhatsApp number has no access token');
                const sent = await sendText(from, reply, phoneNumberId ?? undefined, null, token);
                result.reply = reply;
                const sentMessage = sent && Array.isArray(sent.messages) ? sent.messages[0] : null;
                if (sentMessage?.id) result.replyMessageId = String(sentMessage.id);
              }
            }
          } catch (err) {
            console.error('[WhatsApp] message error:', redactWhatsappSecrets(err));
            result.error = redactWhatsappSecrets(err);
          }
          results.push(result);
        }
      }
    }
  }
  return results;
}
