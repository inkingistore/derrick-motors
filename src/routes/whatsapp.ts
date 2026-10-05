import { Router } from 'express';
import * as whatsapp from '../services/whatsapp';
import { agentReply } from '../services/agent';
import type { AgentMessage } from '../services/ai-agent';

export const whatsappRouter = Router();

const waHistory = new Map<string, AgentMessage[]>();
const WA_HISTORY_MAX = 40;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function waAgentReply(from: string, text: string): Promise<string> {
  const history: AgentMessage[] = waHistory.get(from) || [];
  history.push({ role: 'user', content: String(text).trim() } as AgentMessage);
  const trimmed = history.slice(-WA_HISTORY_MAX);
  const reply = await agentReply(trimmed, { senderPhone: from });
  waHistory.set(from, [...trimmed, { role: 'assistant', content: reply } as AgentMessage].slice(-WA_HISTORY_MAX));
  return reply;
}

// Webhook verification — called once by Meta when you set the webhook URL.
whatsappRouter.get('/webhook', (req, res) => {
  const challenge = whatsapp.handleVerification(req.query as Record<string, unknown>);
  if (challenge !== null) return res.type('text/plain').send(challenge);
  res.status(403).send('Webhook verification failed');
});

// Incoming WhatsApp messages.
whatsappRouter.post('/webhook', async (req, res) => {
  res.status(200).json({ ok: true });
  try {
    const results = await whatsapp.handleWebhook(req.body, waAgentReply);
    for (const r of results) {
      if (r.error) console.log(`[WhatsApp] ${r.from}: ERROR ${r.error}`);
    }
    if (results.length) console.log(`[WhatsApp] handled ${results.length} message(s)`);
  } catch (err) {
    console.error('[WhatsApp] webhook error:', (err as Error).message);
  }
});

// Config status — handy to confirm the webhook is ready.
whatsappRouter.get('/status', (_req, res) => {
  res.json({ configured: whatsapp.isConfigured(), missing: whatsapp.missingConfig() });
});