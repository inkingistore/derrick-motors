import { Router, type Request } from 'express';
import * as whatsapp from '../services/whatsapp';
import { agentReply } from '../services/agent';
import type { AgentMessage } from '../services/ai-agent';
import { requireAdmin } from '../middleware/require-admin';
import { whatsappInbox } from '../db/whatsapp-inbox';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';
import { whatsappConversations, whatsappConversationNotes } from '../db/whatsapp-conversations';
import { employees } from '../db/employees';
import { activity } from '../db/activity';
import { brokerApplications } from '../db/broker-applications';
import { customerRoles } from '../db/customer-roles';
import { customers } from '../db/customers';
import { sql } from '../db/connection';

export const whatsappRouter = Router();

/** Log the unsigned-webhook warning once, not on every delivery. */
let warnedUnsigned = false;

const WA_HISTORY_MAX = 40;

// Rebuild context from durable inbox history so serverless restarts do not erase it.
async function waAgentReply(from: string, text: string, _phoneNumberId?: string | null): Promise<string> {
  const previous = await whatsappInbox.list({ phone: from, limit: WA_HISTORY_MAX });
  const history: AgentMessage[] = previous.reverse().map((message) => ({
    role: message.direction === 'inbound' ? 'user' : 'assistant', content: message.body,
  }));
  history.push({ role: 'user', content: String(text).trim() });
  return agentReply(history.slice(-WA_HISTORY_MAX), { senderPhone: from });
}

// Webhook verification — called once by Meta when you set the webhook URL.
whatsappRouter.get('/webhook', (req, res) => {
  const challenge = whatsapp.handleVerification(req.query as Record<string, unknown>);
  if (challenge !== null) return res.type('text/plain').send(challenge);
  res.status(403).send('Webhook verification failed');
});

// Incoming WhatsApp messages.
whatsappRouter.post('/webhook', async (req, res) => {
  // Authenticate the delivery before touching it. Meta signs the exact request
  // body with the app secret; `app.ts` keeps those raw bytes on the request.
  if (whatsapp.signatureConfigured()) {
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    if (!whatsapp.verifySignature(rawBody, req.headers['x-hub-signature-256'])) {
      return res.status(403).json({ error: 'Invalid signature' });
    }
  } else if (process.env.NODE_ENV === 'production') {
    return res.status(500).json({ error: 'Webhook signature verification is not configured' });
  } else if (whatsapp.isConfigured() && !warnedUnsigned) {
    warnedUnsigned = true;
    console.warn(
      '[WhatsApp] WA_APP_SECRET is not set: webhook signature verification is DISABLED. ' +
        'Add the Meta app secret to reject forged deliveries.'
    );
  }

  // Meta wants a fast 200; the reply is sent asynchronously afterwards.
  res.status(200).json({ ok: true });
  try {
    const payload = req.body as { entry?: Array<{ changes?: Array<{ value?: { messages?: Array<{ id?: string }> } }> }> };
    for (const entry of payload.entry || []) for (const change of entry.changes || []) {
      const value = change.value;
      if (value && Array.isArray(value.messages)) {
        const fresh = [];
        for (const message of value.messages) if (!message.id || !(await whatsappInbox.hasWamid(String(message.id)))) fresh.push(message);
        value.messages = fresh;
      }
    }
    // Status-only deliveries carry no `messages`, so they never reach the
    // message intercept below: reconcile delivery state here, once per payload.
    await whatsapp.handleStatusUpdates(payload);
    const results = await whatsapp.handleWebhook(payload, waAgentReply, async (from, text, phoneNumberId) => {
      const normalized = text.trim().toLowerCase();
      if (normalized === 'cancel broker registration') {
        const pending = await brokerApplications.findPendingByPhone(from);
        if (pending) {
          await brokerApplications.update(pending.id, { status: 'CANCELLED', notes: 'Cancelled by applicant' });
          return 'Your broker application has been cancelled.';
        }
        return undefined;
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
          const customer = await sql.get<{ id: number }>('SELECT id FROM customers WHERE phone=? OR whatsapp=? ORDER BY id DESC LIMIT 1', [from, from]);
          if (customer && !pending.customerId) await sql.run('UPDATE broker_applications SET customer_id=? WHERE id=?', [customer.id, pending.id]);
          await activity.log({ subjectType: 'broker_application', subjectId: pending.id, actor: 'whatsapp', action: 'broker_application_submitted', detail: { phone: from } });
          return 'Thank you. Your broker application has been submitted for approval.';
        }
      }

      // Explicit WhatsApp consent handling (B3). Only these keywords change consent;
      // an ordinary message never opts a broker in or out.
      const consentCustomer = await sql.get<{ id: number }>('SELECT id FROM customers WHERE phone=? OR whatsapp=? ORDER BY id DESC LIMIT 1', [from, from]);
      if (consentCustomer) {
        if (['stop', 'unsubscribe', 'opt out', 'cancel subscription'].includes(normalized)) {
          await customers.setWhatsAppOptOut(consentCustomer.id, 'whatsapp_inbound', 'customer', 'Inbound STOP');
          return 'You have been unsubscribed from WhatsApp messages from Derrick Motors. Reply START to re-subscribe.';
        }
        if (['start', 'subscribe', 'opt in', 'yes'].includes(normalized)) {
          await customers.setWhatsAppOptIn(consentCustomer.id, 'whatsapp_inbound', 'customer');
          return 'You are now subscribed to WhatsApp messages from Derrick Motors.';
        }
      }

      if (normalized !== 'register as new broker') return undefined;

      const existingBroker = await sql.get<{ id: number }>('SELECT id FROM dealers WHERE (phone=? OR whatsapp=?) AND status=\'active\' AND archived_at IS NULL LIMIT 1', [from, from]);
      if (existingBroker) return 'You are already registered as an active broker with Derrick Motors.';

      const application = await brokerApplications.create({ phone: from, sourcePhoneNumberId: phoneNumberId ?? null });
      const customer = await sql.get<{ id: number }>('SELECT id FROM customers WHERE phone=? OR whatsapp=? ORDER BY id DESC LIMIT 1', [from, from]);
      if (customer) await sql.run('UPDATE broker_applications SET customer_id=? WHERE id=?', [customer.id, application.id]);
      return 'Welcome to Derrick Motors broker registration. Please provide your full name.';
    });
    for (const r of results) {
      await whatsappInbox.record({ wamid: r.messageId, phone: r.from, direction: 'inbound', body: r.text, phoneNumberId: r.phoneNumberId, employeeId: r.employeeId });
      if (r.reply) await whatsappInbox.record({ wamid: r.replyMessageId, phone: r.from, direction: 'outbound', body: r.reply, status: 'sent', phoneNumberId: r.phoneNumberId, employeeId: r.employeeId });
      if (r.error) console.log(`[WhatsApp] ${r.from}: ERROR ${r.error}`);
    }
    if (results.length) console.log(`[WhatsApp] handled ${results.length} message(s)`);
  } catch (err) {
    console.error('[WhatsApp] webhook error:', (err as Error).message);
  }
});

// Config status — handy to confirm the webhook is ready.
whatsappRouter.get('/status', requireAdmin, (_req, res) => {
  res.json({ configured: whatsapp.isConfigured(), missing: whatsapp.missingConfig(), signatureConfigured: whatsapp.signatureConfigured() });
});

// Shared inbox history is available only to authenticated, authorized staff.
whatsappRouter.get('/broker-applications', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can review broker applications' });
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const rows = status
    ? await sql.all<any>('SELECT * FROM broker_applications WHERE status=? ORDER BY created_at DESC', [status])
    : await sql.all<any>('SELECT * FROM broker_applications ORDER BY created_at DESC');
  res.json({ applications: rows });
});

whatsappRouter.patch('/broker-applications/:id', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can review broker applications' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const action = String(body.action || '').trim().toLowerCase();
  if (action === 'approve') {
    const application = await sql.get<{ id: number; customer_id: number | null; phone: string; full_name: string | null }>('SELECT id, customer_id, phone, full_name FROM broker_applications WHERE id=?', [id]);
    if (!application) return res.status(404).json({ error: 'Application not found' });
    await sql.tx(async () => {
      await sql.run("UPDATE broker_applications SET status='APPROVED', reviewed_at=?, reviewed_by=?, updated_at=? WHERE id=?", [new Date().toISOString(), 'owner', new Date().toISOString(), id]);
      let customerId = application.customer_id;
      if (!customerId) {
        const existing = await sql.get<{ id: number }>('SELECT id FROM customers WHERE phone=? OR whatsapp=? ORDER BY id DESC LIMIT 1', [application.phone, application.phone]);
        if (existing) customerId = existing.id;
        else {
          const created = await customers.create({ name: application.full_name || 'Broker', phone: application.phone, whatsapp: application.phone, sourceType: 'whatsapp' }, 'owner');
          customerId = created.id;
        }
        if (customerId) await sql.run('UPDATE broker_applications SET customer_id=? WHERE id=?', [customerId, application.id]);
      }
      if (customerId) await customerRoles.grant(customerId, 'BROKER', 'owner');
    });
  } else if (action === 'reject') {
    const reason = body.reason ? String(body.reason).trim() : '';
    if (!reason) return res.status(400).json({ error: 'Rejection reason is required', field: 'reason' });
    await sql.run("UPDATE broker_applications SET status='REJECTED', reviewed_at=?, reviewed_by=?, notes=COALESCE(?,notes), updated_at=? WHERE id=?", [new Date().toISOString(), 'owner', reason, new Date().toISOString(), id]);
  } else {
    return res.status(400).json({ error: "action must be 'approve' or 'reject'" });
  }
  const row = await sql.get('SELECT * FROM broker_applications WHERE id=?', [id]);
  res.json({ application: row });
});

whatsappRouter.get('/templates', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can manage WhatsApp templates' });
  const rows = await sql.all('SELECT * FROM whatsapp_templates ORDER BY name, language');
  res.json({ templates: rows });
});

whatsappRouter.post('/templates', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can manage WhatsApp templates' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const name = String(body.name || '').trim();
  const language = String(body.language || 'en').trim();
  if (!name) return res.status(400).json({ error: 'name is required' });
  const id = await sql.insert('INSERT INTO whatsapp_templates (name, language, status, parameter_count) VALUES (?,?,?,?)',
    [name, language, 'PENDING', Number(body.parameterCount || 0)]);
  const row = await sql.get('SELECT * FROM whatsapp_templates WHERE id=?', [id]);
  res.status(201).json({ template: row });
});

whatsappRouter.patch('/templates/:id', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can manage WhatsApp templates' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const status = String(body.status || '').trim().toUpperCase();
  if (!['PENDING', 'APPROVED', 'REJECTED'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
  await sql.run('UPDATE whatsapp_templates SET status=?, updated_at=? WHERE id=?', [status, new Date().toISOString(), id]);
  const row = await sql.get('SELECT * FROM whatsapp_templates WHERE id=?', [id]);
  res.json({ template: row });
});

whatsappRouter.get('/messages', requireAdmin, async (req, res, next) => {
  try {
    const phone = typeof req.query.phone === 'string' ? req.query.phone.trim() : undefined;
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 300) return res.status(400).json({ error: 'Invalid limit' });
    res.json({ messages: await whatsappInbox.list({ phone, limit }) });
  } catch (error) { next(error); }
});// Owner-only employee WhatsApp number registry (Phase 17B foundation).
whatsappRouter.get('/numbers', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (session.isAdmin) return res.json({ numbers: await employeeWhatsAppNumbers.listAll() });
  if (session.employeeId) return res.json({ numbers: await employeeWhatsAppNumbers.listForEmployee(session.employeeId) });
  return res.status(403).json({ error: 'Forbidden' });
});

whatsappRouter.post('/numbers', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can manage WhatsApp numbers' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const employeeId = Number(body.employeeId);
  const phoneNumberId = String(body.phoneNumberId || '').trim();
  const displayNumber = String(body.displayNumber || '').trim();
  if (!Number.isSafeInteger(employeeId) || employeeId <= 0) return res.status(400).json({ error: 'employeeId is required' });
  if (!phoneNumberId) return res.status(400).json({ error: 'phoneNumberId is required' });
  if (!displayNumber) return res.status(400).json({ error: 'displayNumber is required' });
  const created = await employeeWhatsAppNumbers.create({ employeeId, phoneNumberId, wabaId: body.wabaId ? String(body.wabaId) : null, displayNumber });
  res.status(201).json({ number: created });
});

whatsappRouter.patch('/numbers/:id', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can manage WhatsApp numbers' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const status = String(body.connectionStatus || '').trim();
  if (status === 'connected') await employeeWhatsAppNumbers.markConnected(id);
  else if (status === 'disconnected') await employeeWhatsAppNumbers.markDisconnected(id);
  else return res.status(400).json({ error: "connectionStatus must be 'connected' or 'disconnected'" });
  res.json({ number: await employeeWhatsAppNumbers.get(id) });
});

whatsappRouter.delete('/numbers/:id', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can manage WhatsApp numbers' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  await employeeWhatsAppNumbers.markDisconnected(id);
  res.json({ ok: true });
});
// Conversation routing and internal notes (Phase 17C).
whatsappRouter.get('/conversations', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 100;
  const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 300) : 100;
  if (session.isAdmin) return res.json({ conversations: await whatsappConversations.listAll(safeLimit) });
  if (session.employeeId) return res.json({ conversations: await whatsappConversations.listForEmployee(session.employeeId, safeLimit) });
  return res.status(403).json({ error: 'Forbidden' });
});

whatsappRouter.get('/conversations/:id', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (!session.isAdmin && conversation.employeeId !== session.employeeId) return res.status(403).json({ error: 'Forbidden' });
  const notes = await whatsappConversationNotes.list(id);
  const activityEvents = await activity.list({ subjectType: 'whatsapp_conversation', subjectId: id, limit: 100 });
  res.json({ conversation, notes, activity: activityEvents });
});

whatsappRouter.post('/conversations/:id/transfer', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can transfer conversations' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const toEmployeeId = Number(body.toEmployeeId);
  if (!Number.isSafeInteger(toEmployeeId) || toEmployeeId <= 0) return res.status(400).json({ error: 'toEmployeeId is required' });
  const conversation = await whatsappConversations.transfer(id, toEmployeeId, 'admin', body.reason ? String(body.reason) : null);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  res.json({ conversation });
});

whatsappRouter.post('/conversations/:id/notes', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (!session.isAdmin && conversation.employeeId !== session.employeeId) return res.status(403).json({ error: 'Forbidden' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const note = String(body.body || '').trim();
  if (!note) return res.status(400).json({ error: 'Note body is required' });
  const authorLabel = session.isAdmin ? 'Owner' : `Employee ${session.employeeId}`;
  const created = await whatsappConversationNotes.add({ conversationId: id, authorEmployeeId: session.employeeId ?? null, authorLabel, body: note });
  res.status(201).json({ note: created });
});
// Conversation thread messages.
whatsappRouter.get('/conversations/:id/messages', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (!session.isAdmin && conversation.employeeId !== session.employeeId) return res.status(403).json({ error: 'Forbidden' });
  const messages = await whatsappInbox.list({ phone: conversation.customerPhone, limit: 300 });
  res.json({ conversation, messages: messages.reverse() });
});

// Manual reply from the assigned employee number.
whatsappRouter.post('/conversations/:id/reply', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (!session.isAdmin && conversation.employeeId !== session.employeeId) return res.status(403).json({ error: 'Forbidden' });
  if (!conversation.phoneNumberId) return res.status(400).json({ error: 'No WhatsApp number is assigned to this conversation' });
  const number = await employeeWhatsAppNumbers.getByPhoneNumberId(conversation.phoneNumberId);
  if (!number || number.connectionStatus !== 'connected') return res.status(400).json({ error: 'The assigned WhatsApp number is not connected' });
  if (number.employeeId !== null) {
    const employee = await employees.getById(number.employeeId);
    if (!employee || employee.status !== 'active') return res.status(400).json({ error: 'The assigned employee account is not active' });
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const text = String(body.body || '').trim();
  if (!text) return res.status(400).json({ error: 'Message body is required' });
  const sent = await whatsapp.sendText(conversation.customerPhone, text, conversation.phoneNumberId);
  const sentMessage = sent && Array.isArray(sent.messages) ? sent.messages[0] : null;
  const recorded = await whatsappInbox.record({ wamid: sentMessage?.id ? String(sentMessage.id) : null, phone: conversation.customerPhone, direction: 'outbound', body: text, status: 'sent', phoneNumberId: conversation.phoneNumberId, employeeId: conversation.employeeId });
  await whatsappConversations.setHandlingMode(id, 'human', session.isAdmin ? 'admin' : `employee:${session.employeeId}`);
  res.status(201).json({ message: recorded, sent });
});

// Explicit AI/human handling control.
whatsappRouter.patch('/conversations/:id/handling', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (!session.isAdmin && conversation.employeeId !== session.employeeId) return res.status(403).json({ error: 'Forbidden' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const mode = String(body.mode || '').trim();
  if (mode !== 'ai' && mode !== 'human') return res.status(400).json({ error: "mode must be 'ai' or 'human'" });
  const actor = session.isAdmin ? 'admin' : `employee:${session.employeeId}`;
  const updated = await whatsappConversations.setHandlingMode(id, mode, actor);
  await activity.log({ subjectType: 'whatsapp_conversation', subjectId: id, actor, action: mode === 'human' ? 'human_takeover' : 'ai_resumed', toState: mode });
  res.json({ conversation: updated });
});
