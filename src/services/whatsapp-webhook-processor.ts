import { agentReply } from './agent';
import type { AgentMessage } from './ai-agent';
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
import * as whatsapp from './whatsapp';

const WA_HISTORY_MAX = 40;

type InboundMessage = {
  id?: string;
  type?: string;
  from?: string;
  text?: { body?: string };
  image?: { caption?: string };
  video?: { caption?: string };
  document?: { caption?: string; filename?: string };
  audio?: { mime_type?: string };
  sticker?: { mime_type?: string };
  location?: { name?: string; address?: string; latitude?: number; longitude?: number };
  contacts?: Array<{ name?: { formatted_name?: string } }>;
  button?: { text?: string; payload?: string };
  interactive?: { type?: string; button_reply?: { title?: string; id?: string }; list_reply?: { title?: string; id?: string } };
  reaction?: { emoji?: string; message_id?: string };
  order?: { catalog_id?: string; text?: string };
  system?: { body?: string; new_wa_id?: string };
};

/**
 * Turns every supported inbound WhatsApp message into a durable Inbox row.
 *
 * Text keeps its exact body so AI routing and history are unchanged. Media and
 * rich replies get a readable placeholder instead of being silently dropped by
 * the text-only reservation path.
 */
function describeInboundMessage(message: InboundMessage): { messageType: string; body: string } | null {
  const type = String(message.type || 'text').trim().toLowerCase() || 'text';
  const text = (value: unknown) => String(value ?? '').trim();
  switch (type) {
    case 'text': {
      const body = text(message.text?.body);
      return body ? { messageType: 'text', body } : null;
    }
    case 'image': return { messageType: type, body: text(message.image?.caption) || '[Image]' };
    case 'video': return { messageType: type, body: text(message.video?.caption) || '[Video]' };
    case 'document': return { messageType: type, body: text(message.document?.caption) || text(message.document?.filename) || '[Document]' };
    case 'audio': return { messageType: type, body: '[Audio]' };
    case 'sticker': return { messageType: type, body: '[Sticker]' };
    case 'location': {
      const parts = [message.location?.name, message.location?.address].map(text).filter(Boolean);
      const coordinates = [message.location?.latitude, message.location?.longitude].filter((value) => value !== undefined && value !== null).join(',');
      return { messageType: type, body: parts.join(' — ') || (coordinates ? `[Location ${coordinates}]` : '[Location]') };
    }
    case 'contacts': {
      const names = (message.contacts || []).map((contact) => text(contact?.name?.formatted_name)).filter(Boolean);
      return { messageType: type, body: names.length ? names.join(', ') : '[Contact]' };
    }
    case 'button': return { messageType: type, body: text(message.button?.text) || '[Button reply]' };
    case 'interactive': {
      const reply = message.interactive?.button_reply || message.interactive?.list_reply;
      return { messageType: type, body: text(reply?.title) || '[Interactive reply]' };
    }
    case 'reaction': return { messageType: type, body: text(message.reaction?.emoji) ? `${text(message.reaction?.emoji)} (reaction)` : '[Reaction]' };
    case 'order': return { messageType: type, body: text(message.order?.text) || '[Order]' };
    case 'system': return { messageType: type, body: text(message.system?.body) || '[System message]' };
    default: return { messageType: type, body: `[${type.replace(/_/g, ' ')}]` };
  }
}

async function waAgentReply(from: string, text: string, phoneNumberId?: string | null): Promise<string> {
  const previous = await whatsappInbox.list({ phone: from, phoneNumberId: phoneNumberId ?? null, limit: WA_HISTORY_MAX });
  const history: AgentMessage[] = previous.reverse().map((message) => ({
    role: message.direction === 'inbound' ? 'user' : 'assistant', content: message.body,
  }));
  // The inbound message is persisted before AI processing for durability. Do
  // not append it twice to the conversation context.
  const latest = history[history.length - 1];
  if (latest?.role === 'user' && latest.content === String(text).trim()) history.pop();
  history.push({ role: 'user', content: String(text).trim() });
  return agentReply(history.slice(-WA_HISTORY_MAX), { senderPhone: from });
}

async function interceptBrokerAndConsent(from: string, text: string, phoneNumberId?: string | null): Promise<string | null | undefined> {
  const normalized = text.trim().toLowerCase();
  if (normalized === 'cancel broker registration') {
    const pending = await brokerApplications.findPendingByPhone(from);
    if (pending) {
      await brokerApplications.update(pending.id, { status: 'CANCELLED', notes: 'Cancelled by applicant' });
      return 'Your broker application has been cancelled.';
    }
    return undefined;
  }

  // Consent keywords take precedence over broker-registration prompts.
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
      await brokerApplications.update(pending.id, { fullName: text.trim(), registrationStep: 'awaiting_location' });
      return 'Thank you. What is your business location?';
    }
    if (pending.registrationStep === 'awaiting_location') {
      await brokerApplications.update(pending.id, { location: text.trim(), registrationStep: 'awaiting_categories' });
      return 'Which vehicle categories do you deal in?';
    }
    if (pending.registrationStep === 'awaiting_categories') {
      await brokerApplications.update(pending.id, { vehicleCategories: text.trim(), registrationStep: 'awaiting_brands' });
      return 'Which vehicle brands do you specialize in?';
    }
    if (pending.registrationStep === 'awaiting_brands') {
      await brokerApplications.update(pending.id, { vehicleBrands: text.trim(), registrationStep: 'awaiting_alternative_phone' });
      return 'Please provide an alternative phone number, or reply SKIP.';
    }
    if (pending.registrationStep === 'awaiting_alternative_phone') {
      const alternative = normalized === 'skip' ? null : text.trim();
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
 * Processes one durably queued Meta webhook event. Unknown outcomes are parked
 * as AMBIGUOUS and are never automatically replayed because a reply may already
 * have reached WhatsApp.
 */
export async function processWhatsAppWebhookEvent(eventId: number): Promise<'COMPLETED' | 'AMBIGUOUS' | 'SKIPPED'> {
  const event = await whatsappWebhookEvents.get(eventId);
  if (!event || event.status !== 'QUEUED') return 'SKIPPED';
  const workerId = `wa-webhook-${process.pid}-${Date.now()}-${eventId}`;
  if (!await whatsappWebhookEvents.claim(eventId, workerId, 60000)) return 'SKIPPED';

  try {
    const payload = clonePayload(JSON.parse(event.payload));
    await whatsapp.handleStatusUpdates(payload);

    // Atomically reserve inbound WAMIDs before any AI or outbound side effect.
    // Duplicate deliveries therefore cannot trigger a second AI reply.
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
          const reserved = await whatsappInbox.recordIfNew({
            wamid: String(msg.id), phone: String(msg.from), direction: 'inbound',
            body: described.body, messageType: described.messageType,
            phoneNumberId, employeeId,
          });
          // Only fresh text can trigger an AI or keyword reply. Media is still
          // persisted above, so it appears in the Inbox immediately.
          if (reserved.inserted && described.messageType === 'text') fresh.push(raw);
        }
        value.messages = fresh;
      }
    }

    const results = await whatsapp.handleWebhook(payload, waAgentReply, interceptBrokerAndConsent);
    for (const result of results) {
      // Inbound rows were already reserved; this call is intentionally
      // idempotent. Outbound replies are recorded with their Meta WAMID.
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
    const message = (err as Error)?.message || 'Unknown webhook processing error';
    await whatsappWebhookEvents.ambiguous(eventId, workerId, message).catch(() => {});
    console.error('[WhatsApp] durable webhook processing failed:', message);
    // Some inbound rows may have been reserved before the failure; wake the
    // Inbox so an operator sees them rather than waiting for a manual refresh.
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
