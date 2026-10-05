import { Router } from 'express';
import { agentReply } from '../services/agent';
import type { AgentMessage } from '../services/ai-agent';

export const chatRouter = Router();

chatRouter.post('/', async (req, res) => {
  const { messages } = req.body || {};
  if (!Array.isArray(messages) || !messages.length) {
    return res.status(400).json({ error: 'messages required' });
  }
  try {
    const reply = await agentReply(messages as AgentMessage[]);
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