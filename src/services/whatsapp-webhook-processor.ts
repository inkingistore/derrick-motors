import { agentReply } from './agent';
import { classifyAiError, isConfigured as isAiConfigured } from './ai-agent';
import type { AgentMessage } from './ai-agent';

const AI_UNAVAILABLE_FALLBACK_RW =
  'Muraho! Mumbabarire, umufasha wa AI wa Derrick Motors ntaraboneka ako kanya. ' +
  'Andika ikibazo cyawe hano cyangwa ushyireho numero yawe, umukozi wacu azagusubiza vuba. ' +
  'Ushobora no kuduhamagara kuri +250 788 310 999.';
import { whatsappInbox } from '../db/whatsapp-inbox';
import { brokerApplications } from '../db/broker-applications';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';
import { customers } from '../db/customers';
import { activity } from '../db/activity';
import { sql } from '../db/connection';
import { whatsappPhoneVariants, normalizeWhatsAppPhone } from '../lib/whatsapp-phone';
import { whatsappWebhookEvents } from '../db/whatsapp-webhook-events';
import { whatsappManualSends } from '../db/whatsapp-manual-sends';
import { publishWhatsAppInboxEvent } from '../lib/whatsapp-broadcast';
import { whatsappConversations } from '../db/whatsapp-conversations';
import * as whatsapp from './whatsapp';
import { storeMediaBuffer, detectMediaKind } from './whatsapp-media-store';
import { resolveWhatsAppTokenForPhoneNumberId } from './whatsapp-sender';
import {
  classifyCoexistenceWebhook,
  detectCoexistenceWebhookIssues,
  isCoexistenceOnboardingState,
  uniqueCoexistenceMessages,
  type CoexistenceWebhookIssue,
} from './whatsapp-coexistence';
import { whatsappBusinessAppContacts } from '../db/whatsapp-business-app-contacts';
import { whatsappInboundReservations, parseSideEffects } from '../db/whatsapp-inbound-reservations';
import { whatsappWebhookChangeResults } from '../db/whatsapp-webhook-change-results';
import { whatsappOutboundIntents } from '../db/whatsapp-outbound-intents';

const WA_HISTORY_MAX = 40;

/**
 * D11: AI auto-reply is permitted for a shared/support number (no employeeId)
 * or for the customer's own original source seller on that seller's personal
 * number. It is withheld, with an audit record and human handling, whenever a
 * customer contacts another seller's personal number or has no explicit source.
 */
export async function isWhatsAppAutoReplyAllowed(
  phoneNumberId: string | null | undefined,
  customerPhone: string,
): Promise<boolean> {
  const number = phoneNumberId ? await employeeWhatsAppNumbers.getByPhoneNumberId(phoneNumberId) : null;
  if (!number) return false;
  if (number.employeeId === null) return true; // shared/support number
  const customer = await customers.findByWhatsAppPhone(customerPhone);
  if (customer?.originalSourceSellerEmployeeId === number.employeeId) return true;
  await activity.log({
    subjectType: 'whatsapp_number',
    subjectId: number.id,
    actor: 'system',
    action: 'whatsapp_ai_auto_reply_withheld',
    detail: {
      reason: customer ? 'foreign_personal_number' : 'unattributed_customer',
      phoneNumberId: number.phoneNumberId,
      employeeId: number.employeeId,
      originalSourceSellerEmployeeId: customer?.originalSourceSellerEmployeeId ?? null,
    },
  }).catch((err: unknown) => console.warn('[WhatsApp AI] could not audit withheld auto-reply:', whatsapp.redactWhatsappSecrets(err)));
  const conversation = await whatsappConversations.findOpenByExactNumber(customerPhone, number.phoneNumberId);
  if (conversation && conversation.handlingMode !== 'human') {
    await whatsappConversations.setHandlingMode(conversation.id, 'human', 'system:routing-policy').catch(() => {});
    await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'ai-withheld', conversationId: conversation.id });
  }
  return false;
}

type InboundMessage = {
  id?: string;
  type?: string;
  from?: string;
  text?: { body?: string };
  image?: { id?: string; mime_type?: string; sha256?: string; caption?: string };
  video?: { id?: string; mime_type?: string; caption?: string };
  document?: { id?: string; mime_type?: string; sha256?: string; caption?: string; filename?: string };
  audio?: { id?: string; mime_type?: string; sha256?: string; voice?: boolean };
  voice?: { id?: string; mime_type?: string; sha256?: string };
  sticker?: { id?: string; mime_type?: string };
  location?: { name?: string; address?: string; latitude?: number; longitude?: number };
  contacts?: Array<{ name?: { formatted_name?: string } }>;
  button?: { text?: string; payload?: string };
  interactive?: { type?: string; button_reply?: { title?: string; id?: string }; list_reply?: { title?: string; id?: string } };
  reaction?: { emoji?: string; message_id?: string };
  order?: { catalog_id?: string; text?: string };
  system?: { body?: string; new_wa_id?: string };
  context?: { id?: string; from?: string; referred_product?: unknown };
};

type DescribedInbound = {
  messageType: string;
  body: string;
  mediaId?: string | null;
  mediaMimeType?: string | null;
  mediaFilename?: string | null;
  replyToWamid?: string | null;
};

function text(value: unknown) { return String(value ?? '').trim(); }

export function describeInboundMessage(message: InboundMessage): DescribedInbound | null {
  const type = text(message.type).toLowerCase() || 'text';
  const replyToWamid = text(message.context?.id) || null;
  switch (type) {
    case 'text': {
      const body = text(message.text?.body);
      return body ? { messageType: 'text', body, replyToWamid } : null;
    }
    case 'image':
      return { messageType: 'image', body: text(message.image?.caption) || '[Image]', mediaId: text(message.image?.id) || null, mediaMimeType: text(message.image?.mime_type) || null, replyToWamid };
    case 'video':
      return { messageType: 'video', body: text(message.video?.caption) || '[Video]', mediaId: text(message.video?.id) || null, mediaMimeType: text(message.video?.mime_type) || null, replyToWamid };
    case 'document':
      return { messageType: 'document', body: text(message.document?.caption) || text(message.document?.filename) || '[Document]', mediaId: text(message.document?.id) || null, mediaMimeType: text(message.document?.mime_type) || null, mediaFilename: text(message.document?.filename) || null, replyToWamid };
    case 'audio': {
      const isVoice = Boolean((message.audio as any)?.voice);
      return { messageType: isVoice ? 'voice' : 'audio', body: isVoice ? '[Voice note]' : '[Audio]', mediaId: text(message.audio?.id) || null, mediaMimeType: text(message.audio?.mime_type) || null, replyToWamid };
    }
    case 'voice':
      return { messageType: 'voice', body: '[Voice note]', mediaId: text(message.voice?.id) || null, mediaMimeType: text(message.voice?.mime_type) || null, replyToWamid };
    case 'sticker':
      return { messageType: 'sticker', body: '[Sticker]', mediaId: text(message.sticker?.id) || null, mediaMimeType: text(message.sticker?.mime_type) || null, replyToWamid };
    case 'location': {
      const parts = [message.location?.name, message.location?.address].map(text).filter(Boolean);
      const coordinates = [message.location?.latitude, message.location?.longitude].filter((value) => value !== undefined && value !== null).join(',');
      return { messageType: type, body: parts.join(' - ') || (coordinates ? `[Location ${coordinates}]` : '[Location]'), replyToWamid };
    }
    case 'contacts': {
      const names = (message.contacts || []).map((contact) => text(contact?.name?.formatted_name)).filter(Boolean);
      return { messageType: type, body: names.length ? names.join(', ') : '[Contact]', replyToWamid };
    }
    case 'button':
      return { messageType: type, body: text(message.button?.text) || '[Button reply]', replyToWamid };
    case 'interactive': {
      const reply = message.interactive?.button_reply || message.interactive?.list_reply;
      return { messageType: type, body: text(reply?.title) || '[Interactive reply]', replyToWamid };
    }
    case 'reaction':
      return { messageType: type, body: text(message.reaction?.emoji) ? `${text(message.reaction?.emoji)} (reaction)` : '[Reaction]', replyToWamid: text(message.reaction?.message_id) || replyToWamid };
    case 'order':
      return { messageType: type, body: text(message.order?.text) || '[Order]', replyToWamid };
    case 'system':
      return { messageType: type, body: text(message.system?.body) || '[System message]', replyToWamid };
    default:
      return { messageType: type, body: `[${type.replace(/_/g, ' ')}]`, replyToWamid };
  }
}

async function resolveReplyPreview(conversationId: number, replyToWamid: string | null | undefined) {
  const wamid = text(replyToWamid);
  if (!wamid) return { replyToMessageId: null as number | null, replyToWamid: null as string | null, replyToPreview: null as string | null };
  const target = await whatsappInbox.getByWamid(wamid);
  if (!target || target.conversationId !== conversationId) {
    return { replyToMessageId: target?.id ?? null, replyToWamid: wamid, replyToPreview: target ? target.body.slice(0, 160) : '[Original message unavailable]' };
  }
  const preview = target.body?.slice(0, 160) || `[${target.messageType}]`;
  return { replyToMessageId: target.id, replyToWamid: wamid, replyToPreview: preview };
}

async function downloadAndStoreInboundMedia(messageId: number, conversationId: number, mediaId: string, phoneNumberId: string | null, filename?: string | null) {
  try {
    const resolved = await resolveWhatsAppTokenForPhoneNumberId(phoneNumberId);
    if (!resolved) throw new Error('No access token for the receiving WhatsApp number');
    const meta = await whatsapp.getMediaMetadata(mediaId, resolved.token);
    const buffer = await whatsapp.downloadMedia(meta.url, resolved.token);
    const mime = meta.mimeType || 'application/octet-stream';
    const stored = await storeMediaBuffer({
      conversationId,
      messageKey: `in-${messageId}-${mediaId}`,
      buffer,
      mimeType: mime,
      filename: filename || undefined,
    });
    await whatsappInbox.updateMedia(messageId, {
      mediaStoragePath: stored.storagePath,
      mediaSha256: stored.sha256,
      mediaMimeType: mime,
      mediaFilename: filename || null,
      mediaSize: stored.size,
      mediaStatus: 'downloaded',
    });
  } catch (err) {
    console.error('[WhatsApp] inbound media download failed:', whatsapp.redactWhatsappSecrets(err));
    await whatsappInbox.updateMedia(messageId, { mediaStatus: 'failed' }).catch(() => {});
  }
}

async function waAgentReply(from: string, textMsg: string, phoneNumberId?: string | null): Promise<string> {
  const previous = await whatsappInbox.list({ phone: from, phoneNumberId: phoneNumberId ?? null, limit: WA_HISTORY_MAX });
  const history: AgentMessage[] = previous.reverse().map((message) => ({
    role: message.direction === 'inbound' ? 'user' : 'assistant', content: message.body,
  }));
  const latest = history[history.length - 1];
  if (latest?.role === 'user' && latest.content === String(textMsg).trim()) history.pop();
  history.push({ role: 'user', content: String(textMsg).trim() });

  let conversationId: number | null = null;
  try {
    const registered = phoneNumberId ? await employeeWhatsAppNumbers.getByPhoneNumberId(phoneNumberId) : null;
    const employeeId = registered?.employeeId ?? null;
    const convo = await whatsappConversations.findOpen(from, phoneNumberId ?? null, employeeId);
    conversationId = convo?.id ?? null;
  } catch {
    // Best-effort context; reply can still be generated without conversationId.
  }

  if (!isAiConfigured()) {
    console.warn('[WhatsApp AI] unavailable: OPENAI_API_KEY not configured');
    return AI_UNAVAILABLE_FALLBACK_RW;
  }

  try {
    return await agentReply(history.slice(-WA_HISTORY_MAX), { senderPhone: from, channel: 'whatsapp', conversationId });
  } catch (err) {
    const errClass = classifyAiError(err);
    console.error('[WhatsApp AI] reply failed', JSON.stringify({ errorClass: errClass, conversationId, channel: 'whatsapp' }));
    return AI_UNAVAILABLE_FALLBACK_RW;
  }
}

async function interceptBrokerAndConsent(from: string, textMsg: string, phoneNumberId?: string | null): Promise<string | null | undefined> {
  const normalized = textMsg.trim().toLowerCase();
  if (normalized === 'cancel broker registration') {
    const pending = await brokerApplications.findPendingByPhone(from);
    if (pending) {
      await brokerApplications.update(pending.id, { status: 'CANCELLED', notes: 'Cancelled by applicant' });
      return 'Your broker application has been cancelled.';
    }
    return undefined;
  }

  const consentCustomer = await customers.findByWhatsAppPhone(from);
  if (['stop', 'unsubscribe', 'opt out', 'cancel subscription'].includes(normalized)) {
    if (consentCustomer) await customers.setWhatsAppOptOut(consentCustomer.id, 'whatsapp_inbound', 'customer', 'Inbound STOP');
    return 'You will not receive further WhatsApp messages from Derrick Motors. Reply START only if you want to subscribe again.';
  }
  if (normalized === 'start') {
    if (consentCustomer) {
      await customers.setWhatsAppOptIn(consentCustomer.id, 'whatsapp_inbound', 'customer');
      return 'You are now subscribed to WhatsApp messages from Derrick Motors.';
    }
    return 'Your subscription could not be updated because we could not match this number to a customer record. Please contact Derrick Motors for assistance.';
  }

  const pending = await brokerApplications.findPendingByPhone(from);
  if (pending && pending.registrationStep !== 'completed') {
    if (pending.registrationStep === 'awaiting_name') {
      await brokerApplications.update(pending.id, { fullName: textMsg.trim(), registrationStep: 'awaiting_location' });
      return 'Thank you. What is your business location?';
    }
    if (pending.registrationStep === 'awaiting_location') {
      await brokerApplications.update(pending.id, { location: textMsg.trim(), registrationStep: 'awaiting_categories' });
      return 'Which vehicle categories do you deal in?';
    }
    if (pending.registrationStep === 'awaiting_categories') {
      await brokerApplications.update(pending.id, { vehicleCategories: textMsg.trim(), registrationStep: 'awaiting_brands' });
      return 'Which vehicle brands do you specialize in?';
    }
    if (pending.registrationStep === 'awaiting_brands') {
      await brokerApplications.update(pending.id, { vehicleBrands: textMsg.trim(), registrationStep: 'awaiting_alternative_phone' });
      return 'Please provide an alternative phone number, or reply SKIP.';
    }
    if (pending.registrationStep === 'awaiting_alternative_phone') {
      const alternative = normalized === 'skip' ? null : textMsg.trim();
      await brokerApplications.update(pending.id, { alternativePhone: alternative, registrationStep: 'completed', status: 'PENDING_APPROVAL' });
      const customer = await customers.findByWhatsAppPhone(from);
      if (customer && !pending.customerId) await sql.run('UPDATE broker_applications SET customer_id=? WHERE id=?', [customer.id, pending.id]);
      await activity.log({ subjectType: 'broker_application', subjectId: pending.id, actor: 'whatsapp', action: 'broker_application_submitted', detail: { phone: from } });
      return 'Thank you. Your broker application has been submitted for approval.';
    }
  }

  if (normalized !== 'register as new broker') return undefined;

  const brokerPhoneVariants = whatsappPhoneVariants(from);
  const brokerPhonePlaceholders = brokerPhoneVariants.map(() => '?').join(',');
  const compactPhone = (column: string) => `replace(replace(replace(replace(replace(replace(coalesce(${column},''),'+',''),' ',''),'-',''),'(',''),')',''),'.','')`;
  const existingBroker = brokerPhoneVariants.length
    ? await sql.get<{ id: number }>(`SELECT id FROM dealers WHERE (${compactPhone('phone')} IN (${brokerPhonePlaceholders}) OR ${compactPhone('whatsapp')} IN (${brokerPhonePlaceholders})) AND status='active' AND archived_at IS NULL LIMIT 1`, [...brokerPhoneVariants, ...brokerPhoneVariants])
    : null;
  if (existingBroker) return 'You are already registered as an active broker with Derrick Motors.';

  const application = await brokerApplications.create({ phone: from, sourcePhoneNumberId: phoneNumberId ?? null });
  const customer = await customers.findByWhatsAppPhone(from);
  if (customer) await sql.run('UPDATE broker_applications SET customer_id=? WHERE id=?', [customer.id, application.id]);
  return 'Welcome to Derrick Motors broker registration. Please provide your full name.';
}

function clonePayload<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Phase 1 coexistence handling: classify and persist echoes/history with exact
 * phoneNumberId provenance, and record lifecycle/contact-sync signals.
 * It never generates an AI reply or sends an outbound Cloud API message.
 */
async function processCoexistencePayload(payload: unknown, eventId: number): Promise<{ messagesInserted: number; issues: CoexistenceWebhookIssue[] }> {
  const events = classifyCoexistenceWebhook(payload);
  const issues = detectCoexistenceWebhookIssues(payload);
  if (!events.length && !issues.length) return { messagesInserted: 0, issues };

  // Strip coexistence-only fields before the legacy handler sees the payload.
  // History/media follow-ups can use a top-level `value.messages` container;
  // it must never reach the live AI/send path.
  const root = payload && typeof payload === 'object' ? payload as Record<string, unknown> : null;
  for (const entryValue of Array.isArray(root?.entry) ? root!.entry : []) {
    const entry = entryValue && typeof entryValue === 'object' ? entryValue as Record<string, unknown> : null;
    for (const changeValue of Array.isArray(entry?.changes) ? entry!.changes : []) {
      const change = changeValue && typeof changeValue === 'object' ? changeValue as Record<string, unknown> : null;
      if (!change) continue;
      const value = change.value && typeof change.value === 'object' ? change.value as Record<string, unknown> : null;
      if (!value) continue;
      const field = String(change.field || '').trim();
      // Missing field is legacy-compatible; explicit messages is live.
      // Only explicit non-message fields are stripped as coexistence-only.
      if (!field || field === 'messages') continue;
      // A non-live field is never allowed to carry live message content.
      delete value.messages;
      delete value.history;
      delete value.message_echoes;
      delete value.state_sync;
      if (['history', 'smb_message_echoes', 'smb_app_state_sync'].includes(field)) delete change.field;
    }
  }

  let messagesInserted = 0;
  const numberCache = new Map<string, Awaited<ReturnType<typeof employeeWhatsAppNumbers.getByPhoneNumberId>>>();

  for (const event of events) {
    if (event.kind === 'account_update' && event.lifecycle) {
      const lifecycle = event.lifecycle;
      const numbers = lifecycle.phoneNumberId
        ? [await employeeWhatsAppNumbers.getByPhoneNumberId(lifecycle.phoneNumberId)].filter(Boolean)
        : (await employeeWhatsAppNumbers.listAll()).filter((number) => Boolean(lifecycle.wabaId && number.wabaId === lifecycle.wabaId));
      for (const number of numbers) {
        if (!number || number.onboardingState === 'standalone_cloud_api') continue; // legacy behavior unchanged
        if (!isCoexistenceOnboardingState(number.onboardingState) && number.onboardingState !== 'disconnected' && number.onboardingState !== 'migration_registration_required') continue;
        if (lifecycle.event === 'PARTNER_REMOVED' || lifecycle.event === 'ACCOUNT_OFFBOARDED') {
          await employeeWhatsAppNumbers.markCoexistenceDisconnected(number.id, lifecycle.event);
        } else if (lifecycle.event === 'ACCOUNT_RECONNECTED') {
          await employeeWhatsAppNumbers.markMigrationRequired(number.id, lifecycle.event);
        }
        const coexistenceActions = {
          PARTNER_ADDED: 'whatsapp_coexistence_partner_added',
          PARTNER_REMOVED: 'whatsapp_coexistence_partner_removed',
          ACCOUNT_OFFBOARDED: 'whatsapp_coexistence_account_offboarded',
          ACCOUNT_RECONNECTED: 'whatsapp_coexistence_account_reconnected',
        } as const;
        await activity.log({
          subjectType: 'whatsapp_webhook_event',
          subjectId: eventId,
          actor: 'whatsapp',
          action: coexistenceActions[lifecycle.event],
          detail: {
            phoneNumberId: number.phoneNumberId,
            wabaId: lifecycle.wabaId,
            event: lifecycle.event,
            reason: lifecycle.reason,
            initiatedBy: lifecycle.initiatedBy,
          },
        }).catch(() => {});
      }
      continue;
    }

    if (event.kind === 'smb_app_state_sync' && event.phoneNumberId) {
      await whatsappBusinessAppContacts.upsertMany(event.phoneNumberId, event.contacts)
        .catch((err) => console.error('[WhatsApp] coexistence contact sync failed:', whatsapp.redactWhatsappSecrets(err)));
      await whatsappBusinessAppContacts.removeMany(event.phoneNumberId, event.contacts)
        .catch((err) => console.error('[WhatsApp] coexistence contact removal failed:', whatsapp.redactWhatsappSecrets(err)));
      continue;
    }
  }

  for (const issue of issues) {
    if (!issue.phoneNumberId) continue;
    const number = await employeeWhatsAppNumbers.getByPhoneNumberId(issue.phoneNumberId);
    if (!number || number.onboardingState === 'standalone_cloud_api') continue;
    await employeeWhatsAppNumbers.setCoexistenceSyncStatus(
      number.id,
      issue.syncStatus,
      issue.code,
      issue.errorCode,
    ).catch((err) => console.error('[WhatsApp] coexistence sync status failed:', whatsapp.redactWhatsappSecrets(err)));
    await activity.log({
      subjectType: 'whatsapp_webhook_event',
      subjectId: eventId,
      actor: 'whatsapp',
      action: 'whatsapp_coexistence_sync_status',
      detail: {
        phoneNumberId: number.phoneNumberId,
        code: issue.code,
        errorCode: issue.errorCode,
        status: issue.syncStatus,
      },
    }).catch(() => {});
  }

  for (const ref of uniqueCoexistenceMessages(events)) {
    const phoneNumberId = events.find((event) => event.messages.includes(ref))?.phoneNumberId;
    if (!phoneNumberId || !/^\d{5,30}$/.test(phoneNumberId)) continue;
    let number = numberCache.get(phoneNumberId);
    if (number === undefined) {
      number = await employeeWhatsAppNumbers.getByPhoneNumberId(phoneNumberId);
      numberCache.set(phoneNumberId, number);
    }
    if (!number || !isCoexistenceOnboardingState(number.onboardingState)) continue;

    let customerPhone = ref.customerPhone ? normalizeWhatsAppPhone(ref.customerPhone) : '';
    if (!customerPhone && ref.userId) {
      const mapped = await whatsappBusinessAppContacts.findWaId(phoneNumberId, ref.userId);
      customerPhone = mapped ? normalizeWhatsAppPhone(mapped) : '';
    }
    if (!customerPhone) continue; // never guess a destination number

    const described = describeInboundMessage(ref.raw as InboundMessage);
    if (!described) continue;
    const channel = ref.provenance === 'history' ? 'history' : 'business_app';
    let conversation = await whatsappConversations.findOpenByExactNumber(customerPhone, phoneNumberId);
    if (!conversation) {
      const customer = await customers.findByWhatsAppPhone(customerPhone);
      conversation = await whatsappConversations.getOrCreate({
        customerPhone,
        customerId: customer?.id ?? null,
        employeeId: number.employeeId ?? null,
        phoneNumberId,
      });
    }
    const reserved = await whatsappInbox.recordIfNew({
      wamid: ref.wamid,
      phone: customerPhone,
      direction: ref.direction,
      body: described.body,
      messageType: described.messageType,
      status: ref.direction === 'inbound' ? 'received' : 'sent',
      phoneNumberId,
      employeeId: number.employeeId ?? null,
      conversationId: conversation.id,
      replyToWamid: described.replyToWamid ?? null,
      waChannel: channel,
    });
    if (reserved.inserted) messagesInserted++;
  }

  return { messagesInserted, issues };
}

export async function processWhatsAppWebhookEvent(eventId: number): Promise<'COMPLETED' | 'AMBIGUOUS' | 'SKIPPED'> {
  const event = await whatsappWebhookEvents.get(eventId);
  if (!event || event.status !== 'QUEUED') return 'SKIPPED';
  const workerId = `wa-webhook-${process.pid}-${Date.now()}-${eventId}`;
  if (!await whatsappWebhookEvents.claim(eventId, workerId, 60000)) return 'SKIPPED';

  const pendingDownstream: Array<{ wamid: string; unitKey: string; phoneNumberId: string; messageType: string }> = [];
  try {
    const payload = clonePayload(JSON.parse(event.payload));
    const coexistence = await processCoexistencePayload(payload, eventId);
    await whatsapp.handleStatusUpdates(payload);

    let accountUpdates: any[] = [];
    try {
      const fn = (whatsapp as any).extractWhatsAppAccountUpdateEvents;
      accountUpdates = typeof fn === 'function' ? fn(payload) : [];
    } catch {
      accountUpdates = [];
    }
    for (const update of accountUpdates) {
      if (update.event === 'PARTNER_ADDED' || update.event === 'PARTNER_REMOVED') {
        await activity.log({
          subjectType: 'whatsapp_webhook_event',
          subjectId: eventId,
          actor: 'whatsapp',
          action: update.event === 'PARTNER_ADDED' ? 'whatsapp_account_partner_added' : 'whatsapp_account_partner_removed',
          detail: { wabaId: update.wabaId, phoneNumberId: update.phoneNumberId, event: update.event },
        });
      }
    }

    const routingErrors: string[] = [];
    let changeIndex = -1;
    for (const entry of payload?.entry || []) {
      for (const change of entry.changes || []) {
        changeIndex++;
        // Only explicit non-message webhook fields are excluded from the live
        // inbound path. Missing field stays legacy-compatible (older fixtures).
        const field = String(change?.field || '').trim();
        if (field && field !== 'messages') continue;
        const value = change.value;
        if (!value || !Array.isArray(value.messages)) continue;
        const rawPhoneNumberId = value?.metadata?.phone_number_id;
        const phoneNumberId = typeof rawPhoneNumberId === 'string' || typeof rawPhoneNumberId === 'number'
          ? String(rawPhoneNumberId).trim()
          : '';
        if (!/^\d{5,30}$/.test(phoneNumberId)) {
          routingErrors.push('INVALID_WEBHOOK_PHONE_NUMBER_ID');
          await whatsappWebhookChangeResults.upsert({ webhookEventId: eventId, unitKey: `e:${eventId}:change:${changeIndex}:invalid_phone`, unitKind: 'invalid', phoneNumberId: phoneNumberId || null, status: 'AMBIGUOUS', reasonCode: 'INVALID_WEBHOOK_PHONE_NUMBER_ID' }).catch(() => {});
          // Fail closed: no persistence/intercept/AI/media/token fallback.
          value.messages = [];
          continue;
        }
        const registeredNumber = await employeeWhatsAppNumbers.getByPhoneNumberId(phoneNumberId);
        if (!registeredNumber) {
          routingErrors.push('UNREGISTERED_WEBHOOK_PHONE_NUMBER_ID');
          await whatsappWebhookChangeResults.upsert({ webhookEventId: eventId, unitKey: `e:${eventId}:change:${changeIndex}:unknown_phone`, unitKind: 'invalid', phoneNumberId, status: 'AMBIGUOUS', reasonCode: 'UNREGISTERED_WEBHOOK_PHONE_NUMBER_ID' }).catch(() => {});
          value.messages = [];
          continue;
        }
        const employeeId = registeredNumber.employeeId ?? null;
        const fresh: any[] = [];
        let messageIndex = -1;
        for (const raw of value.messages) {
          messageIndex++;
          const msg = raw as InboundMessage;
          if (!msg?.id || !msg.from) continue;
          const described = describeInboundMessage(msg);
          if (!described) continue;
          const wamid = String(msg.id);
          const unitKey = `e:${eventId}:change:${changeIndex}:msg:${wamid}`;
          const existingResult = await whatsappWebhookChangeResults.get(eventId, unitKey);
          if (existingResult && (existingResult.status === 'COMPLETED' || existingResult.status === 'SKIPPED' || existingResult.status === 'AMBIGUOUS')) {
            // Replay-safe: never repeat completed/ambiguous unit side effects.
            continue;
          }

          // Atomic inbound reservation BEFORE any side effects (conversation/media/interceptor/AI).
          const reservation = await whatsappInboundReservations.reserve({
            wamid,
            webhookEventId: eventId,
            entryIndex: 0,
            changeIndex,
            messageIndex,
            phoneNumberId,
            employeeId,
            customerPhone: String(msg.from),
            ownerWorkerId: workerId,
            leaseMs: 60000,
          });

          if (!reservation.inserted) {
            const existing = reservation.reservation;
            // Conflicting or duplicate delivery: never mutate existing routing and never run side effects.
            if (existing.phoneNumberId !== phoneNumberId) {
              routingErrors.push('CONFLICTING_WAMID_PHONE_NUMBER_ID');
              await whatsappWebhookChangeResults.upsert({ webhookEventId: eventId, unitKey, unitKind: 'live_message', phoneNumberId, wamid, status: 'AMBIGUOUS', reasonCode: 'CONFLICTING_WAMID_PHONE_NUMBER_ID', reservationWamid: wamid }).catch(() => {});
              continue;
            }
            // Stale active processing is not taken over automatically.
            if (existing.status === 'RESERVED' || existing.status === 'PROCESSING' || existing.status === 'INBOUND_PERSISTED') {
              routingErrors.push('INBOUND_RESERVATION_IN_PROGRESS');
              await whatsappWebhookChangeResults.upsert({ webhookEventId: eventId, unitKey, unitKind: 'live_message', phoneNumberId, wamid, status: 'AMBIGUOUS', reasonCode: 'INBOUND_RESERVATION_IN_PROGRESS', reservationWamid: wamid }).catch(() => {});
              continue;
            }
            // COMPLETED/AMBIGUOUS/REVIEW_REQUIRED: dedupe, no side effects.
            await whatsappWebhookChangeResults.upsert({ webhookEventId: eventId, unitKey, unitKind: 'live_message', phoneNumberId, wamid, status: existing.status === 'COMPLETED' ? 'SKIPPED' : 'AMBIGUOUS', reasonCode: existing.lastErrorCode, reservationWamid: wamid }).catch(() => {});
            if (existing.status !== 'COMPLETED') routingErrors.push(existing.lastErrorCode || 'INBOUND_RESERVATION_AMBIGUOUS');
            continue;
          }

          if (!await whatsappInboundReservations.claim(wamid, workerId, 60000)) {
            await whatsappWebhookChangeResults.upsert({ webhookEventId: eventId, unitKey, unitKind: 'live_message', phoneNumberId, wamid, status: 'AMBIGUOUS', reasonCode: 'INBOUND_RESERVATION_CLAIM_FAILED', reservationWamid: wamid }).catch(() => {});
            continue;
          }

          await whatsappWebhookChangeResults.upsert({ webhookEventId: eventId, unitKey, unitKind: 'live_message', phoneNumberId, wamid, status: 'PENDING', reservationWamid: wamid }).catch(() => {});

          // Resolve conversation early so reply context/media are stored against the right thread.
          let conversation = await whatsappConversations.findOpen(String(msg.from), phoneNumberId, employeeId);
          if (!conversation) {
            const customer = await customers.findByWhatsAppPhone(String(msg.from));
            conversation = await whatsappConversations.getOrCreate({ customerPhone: String(msg.from), customerId: customer?.id ?? null, employeeId, phoneNumberId });
          }
          await whatsappInboundReservations.markCheckpoint(wamid, workerId, { conversation_id: conversation.id }).catch(() => {});
          const reply = await resolveReplyPreview(conversation.id, described.replyToWamid);

          const reserved = await whatsappInbox.recordIfNew({
            wamid,
            phone: String(msg.from),
            direction: 'inbound',
            body: described.body,
            messageType: described.messageType,
            phoneNumberId,
            employeeId,
            conversationId: conversation.id,
            replyToWamid: reply.replyToWamid,
            replyToMessageId: reply.replyToMessageId,
            replyToPreview: reply.replyToPreview,
            mediaId: described.mediaId ?? null,
            mediaMimeType: described.mediaMimeType ?? null,
            mediaFilename: described.mediaFilename ?? null,
            mediaStatus: described.mediaId ? 'pending' : null,
          });
          await whatsappInboundReservations.markCheckpoint(wamid, workerId, { message_row_inserted: true, message_id: reserved.message.id }).catch(() => {});

          if (reserved.inserted && described.mediaId) {
            await downloadAndStoreInboundMedia(reserved.message.id, conversation.id, described.mediaId, phoneNumberId, described.mediaFilename);
            await whatsappInboundReservations.markCheckpoint(wamid, workerId, { media_downloaded: true }).catch(() => {});
          }

          // Inbound side effects are persisted. Downstream is NOT terminal yet.
          await whatsappInboundReservations.markInboundPersisted(wamid, workerId, {
            message_row_inserted: true,
            message_id: reserved.message.id,
            message_type: described.messageType,
            downstream_pending: reserved.inserted && described.messageType === 'text',
          }).catch(() => {});
          await whatsappWebhookChangeResults.upsert({ webhookEventId: eventId, unitKey, unitKind: 'live_message', phoneNumberId, wamid, status: 'PENDING', reasonCode: null, reservationWamid: wamid }).catch(() => {});

          // Only fresh text can trigger an AI or keyword reply. Media is still
          // persisted above, so it appears in the Inbox immediately.
          if (reserved.inserted && described.messageType === 'text') {
            fresh.push(raw);
            pendingDownstream.push({ wamid, unitKey, phoneNumberId, messageType: described.messageType });
          } else {
            // No downstream reply path; inbound persistence is the terminal state for this unit.
            await whatsappWebhookChangeResults.upsert({ webhookEventId: eventId, unitKey, unitKind: 'live_message', phoneNumberId, wamid, status: 'COMPLETED', reasonCode: 'INBOUND_PERSISTED_NO_DOWNSTREAM', reservationWamid: wamid }).catch(() => {});
            await whatsappInboundReservations.complete(wamid, workerId, { downstream_terminal: 'no_reply_needed', message_type: described.messageType }).catch(() => {});
          }
        }
        value.messages = fresh;
      }
    }

    const gatedAiReply = async (from: string, textMessage: string, pid?: string | null): Promise<string> => {
      if (!await isWhatsAppAutoReplyAllowed(pid ?? null, from)) return '';
      return waAgentReply(from, textMessage, pid);
    };
    const results = await whatsapp.handleWebhook(
      payload,
      gatedAiReply,
      interceptBrokerAndConsent,
      (pid) => resolveWhatsAppTokenForPhoneNumberId(pid ?? null).then((r) => r?.token ?? null),
    );
    for (const result of results) {
      // Inbound row was already persisted by the reservation phase (recordIfNew) before downstream.
      if (result.reply) {
        await whatsappInbox.record({ wamid: result.replyMessageId, phone: result.from, direction: 'outbound', body: result.reply, status: 'sent', phoneNumberId: result.phoneNumberId, employeeId: result.employeeId });
      }
      if (result.error) console.warn(`[WhatsApp] inbound event ${eventId} for ${result.from} needs review: ${result.error}`);
    }

    // Reconcile downstream terminal state per reserved inbound unit.
    const resultByWamid = new Map<string, typeof results[number]>();
    for (const r of results) { if (r.messageId) resultByWamid.set(String(r.messageId), r); }
    for (const pending of pendingDownstream) {
      const result = resultByWamid.get(pending.wamid);
      const err = result?.error ? String(result.error) : '';
      const isNonFatalTerminal = err === 'WhatsApp number is not connected' || err === 'Conversation is in human handling mode';
      const isAmbiguous = Boolean(err) && !isNonFatalTerminal;
      if (isAmbiguous) {
        routingErrors.push(err);
        await whatsappWebhookChangeResults.upsert({ webhookEventId: eventId, unitKey: pending.unitKey, unitKind: 'live_message', phoneNumberId: pending.phoneNumberId, wamid: pending.wamid, status: 'AMBIGUOUS', reasonCode: err.slice(0, 200), reservationWamid: pending.wamid }).catch(() => {});
        await whatsappInboundReservations.ambiguous(pending.wamid, workerId, err.slice(0, 200), { downstream_terminal: 'ambiguous', downstream_error: err.slice(0, 500) }).catch(() => {});
      } else {
        const terminal = err ? err : (result?.reply ? 'reply_sent' : 'no_reply_needed');
        await whatsappWebhookChangeResults.upsert({ webhookEventId: eventId, unitKey: pending.unitKey, unitKind: 'live_message', phoneNumberId: pending.phoneNumberId, wamid: pending.wamid, status: 'COMPLETED', reasonCode: isNonFatalTerminal ? err.slice(0, 200) : null, reservationWamid: pending.wamid }).catch(() => {});
        await whatsappInboundReservations.complete(pending.wamid, workerId, { downstream_terminal: terminal, reply_wamid: result?.replyMessageId || null }).catch(() => {});
      }
    }

    const errors = [
      ...routingErrors,
      ...results
        .filter((r) => r.error && !['WhatsApp number is not connected', 'Conversation is in human handling mode'].includes(r.error))
        .map((r) => r.error)
        .filter(Boolean),
    ];
    if (errors.length) {
      await whatsappWebhookEvents.ambiguous(eventId, workerId, errors.join('; '));
      await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'incoming' });
      return 'AMBIGUOUS';
    }
    // A recognized coexistence field with an unusable shape must never be
    // acknowledged as a clean completion. Only fixed codes are recorded.
    const ambiguousCodes = [...new Set(coexistence.issues.filter((issue) => issue.ambiguous).map((issue) => issue.code))];
    if (ambiguousCodes.length) {
      await whatsappWebhookEvents.ambiguous(eventId, workerId, `Malformed coexistence payload: ${ambiguousCodes.join(', ')}`);
      await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'incoming-ambiguous' });
      return 'AMBIGUOUS';
    }
    if (coexistence.messagesInserted) {
      await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'coexistence-sync' });
    }
    if (!await whatsappWebhookEvents.complete(eventId, workerId)) {
      await whatsappWebhookEvents.ambiguous(eventId, workerId, 'Worker lost ownership before completion');
      await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'incoming' });
      return 'AMBIGUOUS';
    }
    await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'incoming' });
    return 'COMPLETED';
  } catch (err) {
    const message = whatsapp.redactWhatsappSecrets(err);
    for (const pending of pendingDownstream) {
      await whatsappWebhookChangeResults.upsert({ webhookEventId: eventId, unitKey: pending.unitKey, unitKind: 'live_message', phoneNumberId: pending.phoneNumberId, wamid: pending.wamid, status: 'AMBIGUOUS', reasonCode: 'DOWNSTREAM_PROCESSING_EXCEPTION', reservationWamid: pending.wamid }).catch(() => {});
      await whatsappInboundReservations.ambiguous(pending.wamid, workerId, 'DOWNSTREAM_PROCESSING_EXCEPTION', { downstream_terminal: 'exception', downstream_error: message.slice(0, 500) }).catch(() => {});
    }
    await whatsappWebhookEvents.ambiguous(eventId, workerId, message).catch(() => {});
    console.error('[WhatsApp] durable webhook processing failed:', message);
    await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'incoming-ambiguous' });
    return 'AMBIGUOUS';
  }
}

export async function runWhatsAppWebhookRecovery(limit = 10) {
  const recovered = await whatsappWebhookEvents.recoverStale();
  const manualSendsRecovered = await whatsappManualSends.recoverStale();
  const inboundReservationsRecovered = await whatsappInboundReservations.recoverStale();
  const outboundIntentsRecovered = await whatsappOutboundIntents.recoverStale();
  const queued = await whatsappWebhookEvents.queued(limit);
  const summary = { recoveredAmbiguous: recovered, manualSendsRecoveredAmbiguous: manualSendsRecovered, inboundReservationsRecoveredAmbiguous: inboundReservationsRecovered, outboundIntentsRecoveredAmbiguous: outboundIntentsRecovered, considered: queued.length, completed: 0, ambiguous: 0, skipped: 0 };
  for (const event of queued) {
    const result = await processWhatsAppWebhookEvent(event.id);
    if (result === 'COMPLETED') summary.completed++;
    else if (result === 'AMBIGUOUS') summary.ambiguous++;
    else summary.skipped++;
  }
  return summary;
}
