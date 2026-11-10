import { Router, type Request } from 'express';
import * as whatsapp from '../services/whatsapp';
import { agentReply } from '../services/agent';
import type { AgentMessage } from '../services/ai-agent';
import { requireAdmin } from '../middleware/require-admin';
import { whatsappInbox } from '../db/whatsapp-inbox';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';
import { whatsappConversations, whatsappConversationNotes } from '../db/whatsapp-conversations';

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
    const results = await whatsapp.handleWebhook(payload, waAgentReply);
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
  res.json({ conversation, notes });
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
