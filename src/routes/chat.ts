import { Router } from 'express';
import { agentReply } from '../services/agent';
import { isConfigured, type AgentMessage } from '../services/ai-agent';
import { consumeRateLimit, clientIp } from '../lib/rate-limit';

export const chatRouter = Router();

/** One conversation is a handful of short turns; these caps just stop abuse. */
const CHAT_WINDOW_MS = 5 * 60 * 1000;
const CHAT_MAX_PER_WINDOW = 30;
const MAX_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 4000;

/** Keep only well-formed turns, newest last, capped in count and length. */
function cleanMessages(input: unknown): AgentMessage[] {
  if (!Array.isArray(input)) return [];
  return input
    .slice(-MAX_MESSAGES)
    .filter((m): m is { role: string; content: string } => Boolean(m) && typeof m === 'object')
    .map((m): AgentMessage => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: typeof m.content === 'string' ? m.content.slice(0, MAX_MESSAGE_CHARS) : '',
    }))
    .filter((m) => m.content.trim().length > 0);
}

chatRouter.post('/', async (req, res) => {
  try {
    // Best-effort: an unavailable counter must not take the assistant down.
    try {
      const limit = await consumeRateLimit(`chat:${clientIp(req)}`, CHAT_MAX_PER_WINDOW, CHAT_WINDOW_MS);
      if (!limit.allowed) {
        return res.status(429).json({
          error: 'Too many messages. Please wait a moment or contact us on WhatsApp.',
          code: 'assistant_busy',
        });
      }
    } catch (limitErr) {
      console.error('[chat] rate limit unavailable:', (limitErr as Error).message);
    }

    const messages = cleanMessages(req.body?.messages);
    if (!messages.length) {
      return res.status(400).json({ error: 'messages required' });
    }

    // A deploy without the AI key is a configuration gap, not a crash: say so
    // clearly so the widget offers WhatsApp instead of a dead end.
    if (!isConfigured()) {
      console.error('[chat] AI provider is not configured; set GEMINI_API_KEY (or OPENAI_API_KEY).');
      return res.status(503).json({
        error: 'Our assistant is not available right now. Please message us on WhatsApp.',
        code: 'assistant_unavailable',
      });
    }

    const reply = await agentReply(messages);
    res.json({ reply });
  } catch (err) {
    const message = (err as Error).message || '';
    console.error('chat error:', message);
    // Every configured model is rate-limited. Say so explicitly so the chat
    // widget can offer WhatsApp instead of a dead end.
    if (/429|quota|rate limit|resource_exhausted|unavailable|all AI models/i.test(message)) {
      return res.status(503).json({
        error: 'Our assistant is busy right now.',
        code: 'assistant_busy',
      });
    }
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});
