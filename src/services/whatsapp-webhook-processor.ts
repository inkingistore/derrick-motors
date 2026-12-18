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
import { whatsappPhoneVariants } from '../lib/whatsapp-phone';
import { whatsappWebhookEvents } from '../db/whatsapp-webhook-events';
import { whatsappManualSends } from '../db/whatsapp-manual-sends';
import { publishWhatsAppInboxEvent } from '../lib/whatsapp-broadcast';
import { whatsappConversations } from '../db/whatsapp-conversations';
import * as whatsapp from './whatsapp';
import { storeMediaBuffer, detectMediaKind } from './whatsapp-media-store';
import { resolveWhatsAppTokenForPhoneNumberId } from './whatsapp-sender';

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

export async function processWhatsAppWebhookEvent(eventId: number): Promise<'COMPLETED' | 'AMBIGUOUS' | 'SKIPPED'> {
  const event = await whatsappWebhookEvents.get(eventId);
  if (!event || event.status !== 'QUEUED') return 'SKIPPED';
  const workerId = `wa-webhook-${process.pid}-${Date.now()}-${eventId}`;
  if (!await whatsappWebhookEvents.claim(eventId, workerId, 60000)) return 'SKIPPED';

  try {
    const payload = clonePayload(JSON.parse(event.payload));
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

    for (const entry of payload?.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value;
        if (!value || !Array.isArray(value.messages)) continue;
        const phoneNumberId = value.metadata?.phone_number_id ? String(value.metadata.phone_number_id) : null;
        const registeredNumber = phoneNumberId ? await employeeWhatsAppNumbers.getByPhoneNumberId(phoneNumberId) : null;
        const employeeId = registeredNumber?.employeeId ?? null;
        const fresh: any[] = [];
        for (const raw of value.messages) {
          const msg = raw as InboundMessage;
          if (!msg?.id || !msg.from) continue;
          const described = describeInboundMessage(msg);
          if (!described) continue;

          // Resolve conversation early so reply context/media are stored against the right thread.
          let conversation = await whatsappConversations.findOpen(String(msg.from), phoneNumberId, employeeId);
          if (!conversation) {
            const customer = await customers.findByWhatsAppPhone(String(msg.from));
            conversation = await whatsappConversations.getOrCreate({ customerPhone: String(msg.from), customerId: customer?.id ?? null, employeeId, phoneNumberId });
          }
          const reply = await resolveReplyPreview(conversation.id, described.replyToWamid);

          const reserved = await whatsappInbox.recordIfNew({
            wamid: String(msg.id),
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

          if (reserved.inserted && described.mediaId) {
            await downloadAndStoreInboundMedia(reserved.message.id, conversation.id, described.mediaId, phoneNumberId, described.mediaFilename);
          }

          // Only fresh text can trigger an AI or keyword reply. Media is still
          // persisted above, so it appears in the Inbox immediately.
          if (reserved.inserted && described.messageType === 'text') fresh.push(raw);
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
      await whatsappInbox.record({ wamid: result.messageId, phone: result.from, direction: 'inbound', body: result.text, phoneNumberId: result.phoneNumberId, employeeId: result.employeeId });
      if (result.reply) {
        await whatsappInbox.record({ wamid: result.replyMessageId, phone: result.from, direction: 'outbound', body: result.reply, status: 'sent', phoneNumberId: result.phoneNumberId, employeeId: result.employeeId });
      }
      if (result.error) console.warn(`[WhatsApp] inbound event ${eventId} for ${result.from} needs review: ${result.error}`);
    }

    const errors = results
      .filter((r) => r.error && !['WhatsApp number is not connected', 'Conversation is in human handling mode'].includes(r.error))
      .map((r) => r.error)
      .filter(Boolean);
    if (errors.length) {
      await whatsappWebhookEvents.ambiguous(eventId, workerId, errors.join('; '));
      await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'incoming' });
      return 'AMBIGUOUS';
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
    await whatsappWebhookEvents.ambiguous(eventId, workerId, message).catch(() => {});
    console.error('[WhatsApp] durable webhook processing failed:', message);
    await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'incoming-ambiguous' });
    return 'AMBIGUOUS';
  }
}

export async function runWhatsAppWebhookRecovery(limit = 10) {
  const recovered = await whatsappWebhookEvents.recoverStale();
  const manualSendsRecovered = await whatsappManualSends.recoverStale();
  const queued = await whatsappWebhookEvents.queued(limit);
  const summary = { recoveredAmbiguous: recovered, manualSendsRecoveredAmbiguous: manualSendsRecovered, considered: queued.length, completed: 0, ambiguous: 0, skipped: 0 };
  for (const event of queued) {
    const result = await processWhatsAppWebhookEvent(event.id);
    if (result === 'COMPLETED') summary.completed++;
    else if (result === 'AMBIGUOUS') summary.ambiguous++;
    else summary.skipped++;
  }
  return summary;
}
