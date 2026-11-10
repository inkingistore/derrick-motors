import { Router, type Request } from 'express';
import * as whatsapp from '../services/whatsapp';
import { agentReply } from '../services/agent';
import type { AgentMessage } from '../services/ai-agent';
import { requireAdmin } from '../middleware/require-admin';
import { whatsappInbox } from '../db/whatsapp-inbox';

export const whatsappRouter = Router();

/** Log the unsigned-webhook warning once, not on every delivery. */
let warnedUnsigned = false;

const WA_HISTORY_MAX = 40;

// Rebuild context from durable inbox history so serverless restarts do not erase it.
async function waAgentReply(from: string, text: string): Promise<string> {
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
      await whatsappInbox.record({ wamid: r.messageId, phone: r.from, direction: 'inbound', body: r.text });
      if (r.reply) await whatsappInbox.record({ wamid: r.replyMessageId, phone: r.from, direction: 'outbound', body: r.reply, status: 'sent' });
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
});