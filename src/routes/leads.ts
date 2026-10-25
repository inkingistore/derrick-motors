import { Router } from 'express';
import { db } from '../db';
import { requireAdmin } from '../middleware/require-admin';
import { consumeRateLimit, clientIp } from '../lib/rate-limit';

export const leadsRouter = Router();

/** Public contact-form limits: generous for a real visitor, hostile to a script. */
const LEAD_WINDOW_MS = 10 * 60 * 1000;
const LEAD_MAX_PER_WINDOW = 5;
const NAME_MAX = 80;
const PHONE_MAX = 40;
const INTEREST_MAX = 200;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * A phone number, not a free-text field: digits with optional `+`, spaces,
 * dashes, dots and parentheses, and 7-15 digits after cleaning. Deliberately
 * loose about formatting so a real Rwandan number is never rejected.
 */
function validPhone(value: string): boolean {
  if (!/^[+0-9()\s.-]+$/.test(value)) return false;
  const digits = value.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

// List saved leads (admin).
leadsRouter.get('/', requireAdmin, async (_req, res) => {
  res.json({ leads: await db.leads.all() });
});

// Save a lead directly from the site contact form (public, no AI key needed).
leadsRouter.post('/', async (req, res) => {
  try {
    // Best-effort: a broken counter must not block a real customer's message.
    try {
      const limit = await consumeRateLimit(`lead:${clientIp(req)}`, LEAD_MAX_PER_WINDOW, LEAD_WINDOW_MS);
      if (!limit.allowed) {
        return res.status(429).json({
          error: 'Too many messages sent. Please try again in a few minutes or contact us on WhatsApp.',
        });
      }
    } catch (limitErr) {
      console.error('[leads] rate limit unavailable:', (limitErr as Error).message);
    }

    const name = text(req.body?.name);
    const phone = text(req.body?.phone);
    const interest = text(req.body?.interest);

    if (!name || !phone) {
      return res.status(400).json({ error: 'Name and phone are required.' });
    }
    if (name.length > NAME_MAX || phone.length > PHONE_MAX || interest.length > INTEREST_MAX) {
      return res.status(400).json({ error: 'Please keep your name, phone and interest reasonably short.' });
    }
    if (!validPhone(phone)) {
      return res.status(400).json({ error: 'Please enter a valid phone number.' });
    }

    const lead = await db.leads.add({
      name,
      phone,
      interest: interest || 'General interest',
      at: new Date().toISOString(),
    });
    res.status(201).json({ ok: true, lead });
  } catch (err) {
    // Never echo a database error to an anonymous visitor.
    console.error('[leads] save failed:', (err as Error).message);
    res.status(500).json({ error: 'Could not save your message. Please try again or contact us on WhatsApp.' });
  }
});
