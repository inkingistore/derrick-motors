import { Router } from 'express';
import { db } from '../db';
import { requireAdmin } from '../middleware/require-admin';

export const leadsRouter = Router();

// List saved leads (admin).
leadsRouter.get('/', requireAdmin, (_req, res) => {
  res.json({ leads: db.leads.all() });
});

// Save a lead directly from the site contact form (public, no AI key needed).
leadsRouter.post('/', (req, res) => {
  try {
    const name = String((req.body && req.body.name) || '').trim();
    const phone = String((req.body && req.body.phone) || '').trim();
    const interest = String((req.body && req.body.interest) || '').trim();
    if (!name || !phone) {
      return res.status(400).json({ error: 'Name and phone are required.' });
    }
    const lead = db.leads.add({
      name,
      phone,
      interest: interest || 'General interest',
      at: new Date().toISOString(),
    });
    res.status(201).json({ ok: true, lead });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});