import { Router, type Request } from 'express';
import crypto from 'node:crypto';
import * as whatsapp from '../services/whatsapp';
import { processWhatsAppWebhookEvent } from '../services/whatsapp-webhook-processor';
import { whatsappWebhookEvents } from '../db/whatsapp-webhook-events';
import { whatsappManualSends } from '../db/whatsapp-manual-sends';
import { requireAdmin } from '../middleware/require-admin';
import { whatsappInbox } from '../db/whatsapp-inbox';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';
import { employees } from '../db/employees';
import { whatsappConversations, whatsappConversationNotes } from '../db/whatsapp-conversations';
import { activity } from '../db/activity';
import { brokerApplications } from '../db/broker-applications';
import { customerRoles } from '../db/customer-roles';
import { customers } from '../db/customers';
import { sql } from '../db/connection';
import { whatsappPhoneVariants, compactPhoneSql } from '../lib/whatsapp-phone';
import { isWithinWindow } from '../lib/database-time';
import { broadcastWhatsAppInboxEvent, addWhatsAppInboxClient, removeWhatsAppInboxClient } from '../lib/whatsapp-broadcast';

export const whatsappRouter = Router();

/** Log the unsigned-webhook warning once, not on every delivery. */
let warnedUnsigned = false;

async function isWhatsAppServiceWindowOpen(phone: string, phoneNumberId: string): Promise<boolean> {
  const variants = whatsappPhoneVariants(phone);
  if (!variants.length) return false;
  const row = await sql.get<{ created_at: string }>(
    `SELECT created_at FROM whatsapp_messages WHERE ${compactPhoneSql()} IN (${variants.map(() => '?').join(',')}) AND phone_number_id=? AND direction='inbound' ORDER BY created_at DESC LIMIT 1`,
    [...variants, phoneNumberId],
  );
  if (!row?.created_at) return false;
  return isWithinWindow(row.created_at, 24 * 60 * 60 * 1000);
}

// Webhook verification — called once by Meta when you set the webhook URL.
whatsappRouter.get('/webhook', (req, res) => {
  const challenge = whatsapp.handleVerification(req.query as Record<string, unknown>);
  if (challenge !== null) return res.type('text/plain').send(challenge);
  res.status(403).send('Webhook verification failed');
});

// Persist the signed payload before acknowledging Meta. Processing is
// idempotent by payload digest and inbound WAMID; a retry cannot trigger a
// second AI response. If the function is stopped mid-flight, the cron worker
// will park the event as AMBIGUOUS rather than blindly replaying a possible send.
whatsappRouter.post('/webhook', async (req, res) => {
  if (whatsapp.signatureConfigured()) {
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    if (!whatsapp.verifySignature(rawBody, req.headers['x-hub-signature-256'])) {
      return res.status(403).json({ error: 'Invalid signature' });
    }
  } else if (process.env.NODE_ENV === 'production') {
    return res.status(500).json({ error: 'Webhook signature verification is not configured' });
  } else if (whatsapp.isConfigured() && !warnedUnsigned) {
    warnedUnsigned = true;
    console.warn('[WhatsApp] WA_APP_SECRET is not set: webhook signature verification is DISABLED. Add the Meta app secret to reject forged deliveries.');
  }

  const correlationId = crypto.randomUUID();
  try {
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    const digest = crypto.createHash('sha256').update(rawBody || Buffer.from(JSON.stringify(req.body || {}))).digest('hex');
    console.info(`[WhatsApp][${correlationId}] webhook received, digest=${digest.slice(0, 12)}`);
    const { event, inserted } = await whatsappWebhookEvents.enqueue(digest, req.body || {});
    console.info(`[WhatsApp][${correlationId}] event ${event.id} ${inserted ? 'enqueued' : 'duplicate'}`);
    if (inserted) await processWhatsAppWebhookEvent(event.id);
    broadcastWhatsAppInboxEvent({ type: 'whatsapp:update', reason: inserted ? 'incoming' : 'duplicate', conversationId: null });
    return res.status(200).json({ ok: true, duplicate: !inserted });
  } catch (err) {
    console.error(`[WhatsApp][${correlationId}] could not durably accept webhook:`, (err as Error)?.message || 'unknown error');
    // A non-2xx tells Meta it may retry. Never acknowledge an event we failed to persist.
    return res.status(503).json({ error: 'Webhook could not be durably accepted' });
  }
});

// Config status — handy to confirm the webhook is ready.
whatsappRouter.get('/status', requireAdmin, async (_req, res) => {
  const registeredNumbers = await employeeWhatsAppNumbers.listAll();
  const missing = whatsapp.missingConfig();
  const connectedNumbers = registeredNumbers.filter((number) => number.connectionStatus === 'connected' && number.verificationStatus === 'verified').length;
  if (!connectedNumbers && !process.env.WA_PHONE_NUMBER_ID) missing.push('verify at least one WhatsApp phone number with Meta or set WA_PHONE_NUMBER_ID');
  res.json({ configured: whatsapp.isConfigured() && missing.length === 0, missing, signatureConfigured: whatsapp.signatureConfigured(), registeredNumbers: registeredNumbers.length, connectedNumbers });
});

whatsappRouter.get('/diagnostics/meta', requireAdmin, async (_req, res) => {
  const session = (_req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can view WhatsApp diagnostics' });
  const numbers = await employeeWhatsAppNumbers.listAll();
  const wabaId = numbers.find((n) => n.wabaId)?.wabaId || String(process.env.WA_WABA_ID || '').trim() || null;
  let subscribedApps: unknown = null;
  let subscriptionError: string | null = null;
  if (wabaId) {
    try { subscribedApps = await whatsapp.fetchMetaSubscribedApps(wabaId); }
    catch (err) { subscriptionError = (err as Error).message; }
  } else {
    subscriptionError = 'No WABA ID is configured';
  }
  res.json({
    configured: whatsapp.isConfigured(),
    signatureConfigured: whatsapp.signatureConfigured(),
    registeredNumbers: numbers.length,
    connectedNumbers: numbers.filter((n) => n.connectionStatus === 'connected' && n.verificationStatus === 'verified').length,
    wabaIdPresent: Boolean(wabaId),
    subscribedApps,
    subscriptionError
  });
});

// Events whose worker stopped or whose reply outcome was uncertain are never
// replayed automatically. Only the owner can close the review item; a new reply
// must be sent manually from the conversation after checking the inbox/Meta.
whatsappRouter.get('/webhook-events/ambiguous', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Only the owner can review webhook events' });
  const events = await whatsappWebhookEvents.listAmbiguous(50);
  res.json({ events: events.map(({ id, status, attempts, errorMessage, receivedAt, processedAt }) => ({ id, status, attempts, errorMessage, receivedAt, processedAt })) });
});

whatsappRouter.get('/manual-sends/ambiguous', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Only the owner can review manual send outcomes' });
  const events = await whatsappManualSends.listAmbiguous(50);
  res.json({ events: events.map(({ id, conversationId, phoneNumberId, recipientPhone, messageType, status, wamid, errorMessage, createdAt }) => ({ id, conversationId, phoneNumberId, recipientPhone, messageType, status, wamid, errorMessage, createdAt })) });
});

whatsappRouter.post('/manual-sends/:id/review', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Only the owner can review manual send outcomes' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid manual send id' });
  const note = String(req.body?.note || '').trim().slice(0, 1000);
  if (!note) return res.status(400).json({ error: 'A review note is required' });
  const updated = await whatsappManualSends.markReviewed(id, note);
  if (!updated) return res.status(409).json({ error: 'Manual send is not awaiting review' });
  await activity.log({ subjectType: 'whatsapp_manual_send', subjectId: id, actor: 'owner', action: 'manual_whatsapp_send_reviewed', detail: { note } });
  res.json({ ok: true, reviewed: true, resent: false });
});

whatsappRouter.post('/webhook-events/:id/review', requireAdmin, async (req, res) => {
  if (!(req as any).session?.isAdmin) return res.status(403).json({ error: 'Only the owner can review webhook events' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid event id' });
  const note = String(req.body?.note || '').trim().slice(0, 1000);
  if (!note) return res.status(400).json({ error: 'A review note is required' });
  const updated = await whatsappWebhookEvents.markReviewed(id, note);
  if (!updated) return res.status(409).json({ error: 'Webhook event is not awaiting review' });
  await activity.log({ subjectType: 'whatsapp_webhook_event', subjectId: id, actor: 'owner', action: 'whatsapp_webhook_event_reviewed', detail: { note } });
  res.json({ ok: true, reviewed: true });
});

// Server-sent events for authenticated Inbox clients. The connection is
// intentionally short-lived on serverless platforms; the client reconnects
// automatically and falls back to polling if needed.
whatsappRouter.get('/events', requireAdmin, (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write('event: ready\ndata: {}\n\n');
  addWhatsAppInboxClient(res);
  const heartbeat = setInterval(() => {
    try { res.write(': heartbeat\n\n'); } catch { /* cleaned up below */ }
  }, 15000);
  const cleanup = () => {
    clearInterval(heartbeat);
    removeWhatsAppInboxClient(res);
    try { res.end(); } catch { /* ignore */ }
  };
  req.on('close', cleanup);
  req.on('error', cleanup);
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
        const existing = await customers.findByWhatsAppPhone(application.phone);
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

// Staff may view the safe, approved template catalogue for sending replies.
whatsappRouter.get('/templates/approved', requireAdmin, async (_req, res) => {
  const rows = await sql.all('SELECT name, language, parameter_count FROM whatsapp_templates WHERE status=\'APPROVED\' ORDER BY name, language');
  res.json({ templates: rows });
});

whatsappRouter.post('/templates/sync', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can sync Meta templates' });
  const requestedWabaId = String(req.body?.wabaId || '').trim();
  const numbers = await employeeWhatsAppNumbers.listAll();
  const wabaIds = requestedWabaId
    ? [requestedWabaId]
    : [...new Set(numbers.map((number) => number.wabaId).filter((id): id is string => Boolean(id)))];
  if (!wabaIds.length) return res.status(400).json({ error: 'No WABA ID found. Register a WhatsApp number with its WABA ID or provide wabaId.' });
  if (wabaIds.some((id) => !/^\d{5,30}$/.test(id))) return res.status(400).json({ error: 'Invalid WABA ID' });
  const registeredWabas = [...new Set(numbers.map((number) => number.wabaId).filter((id): id is string => Boolean(id)))];
  if (registeredWabas.length > 1 || (requestedWabaId && registeredWabas.some((id) => id !== requestedWabaId))) {
    return res.status(409).json({ error: 'The current shared template registry supports one WABA per Derrick Motors deployment. Keep both numbers under the same WABA before syncing templates.' });
  }

  // Fetch every account first. If Meta rejects one request, preserve the last
  // known local catalogue rather than partially changing approval states.
  const fetched = await Promise.all(wabaIds.map(async (wabaId) => ({ wabaId, templates: await whatsapp.fetchMetaMessageTemplates(wabaId) })));
  let synced = 0;
  const results: Array<{ wabaId: string; count: number }> = [];
  await sql.tx(async () => {
    // Anything absent from Meta's current catalogue must no longer remain
    // locally APPROVED. Non-approved Meta states map to PENDING (fail closed).
    await sql.run(`UPDATE whatsapp_templates SET status='PENDING', updated_at=${sql.nowExpr}`);
    for (const account of fetched) {
      for (const template of account.templates) {
        const name = String(template.name || '').trim();
        const language = String(template.language || '').trim();
        if (!name || !language) continue;
        const metaStatus = String(template.status || '').toUpperCase();
        const components = template.components || [];
        const bodyText = components.filter((component) => String(component.type || '').toUpperCase() === 'BODY').map((component) => String(component.text || '')).join(' ');
        const namedParameters = /\{\{[a-zA-Z_][a-zA-Z0-9_]*\}\}/.test(bodyText);
        // sendTemplate currently supports positional BODY text parameters only.
        // Fail closed for header media/variables, dynamic button parameters,
        // carousels or any other component that needs a different payload shape.
        const unsupportedComponents = components.some((component) => {
          const type = String(component.type || '').toUpperCase();
          const raw = JSON.stringify(component);
          if (type === 'BODY') return false;
          if (type === 'HEADER') return Boolean(component.format && String(component.format).toUpperCase() !== 'TEXT') || /\{\{/.test(String(component.text || ''));
          if (type === 'BUTTONS') return /\{\{/.test(raw);
          return /\{\{/.test(raw) || !['FOOTER'].includes(type);
        });
        const status = metaStatus === 'APPROVED' && String(template.parameter_format || 'POSITIONAL').toUpperCase() !== 'NAMED' && !namedParameters && !unsupportedComponents ? 'APPROVED' : metaStatus === 'REJECTED' ? 'REJECTED' : 'PENDING';
        const parameterCount = [...bodyText.matchAll(/\{\{(\d+)\}\}/g)].reduce((max, match) => Math.max(max, Number(match[1]) || 0), 0);
        await sql.run(`INSERT INTO whatsapp_templates (name, language, status, parameter_count) VALUES (?,?,?,?)
          ON CONFLICT(name, language) DO UPDATE SET status=excluded.status, parameter_count=excluded.parameter_count, updated_at=${sql.nowExpr}`,
          [name, language, status, parameterCount]);
        synced++;
      }
      results.push({ wabaId: account.wabaId, count: account.templates.length });
    }
  });
  await activity.log({ subjectType: 'whatsapp_template', subjectId: 0, actor: 'owner', action: 'whatsapp_templates_synced', detail: { results, synced } });
  res.json({ ok: true, synced, accounts: results });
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
  if (!['PENDING', 'REJECTED'].includes(status)) return res.status(400).json({ error: 'APPROVED status is synchronized from Meta and cannot be set manually' });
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
  const rawEmployeeId = body.employeeId;
  const phoneNumberId = String(body.phoneNumberId || '').trim();
  const displayNumber = String(body.displayNumber || '').trim();
  let employeeId: number | null = null;
  if (rawEmployeeId !== undefined && rawEmployeeId !== null && String(rawEmployeeId).trim() !== '') {
    employeeId = Number(rawEmployeeId);
    if (!Number.isSafeInteger(employeeId) || employeeId <= 0) return res.status(400).json({ error: 'employeeId must be a positive integer or omitted for a shared number' });
    const employee = await employees.getById(employeeId);
    if (!employee || employee.status !== 'active') return res.status(400).json({ error: 'Select an active employee' });
  }
  if (!/^\d{5,30}$/.test(phoneNumberId)) return res.status(400).json({ error: 'phoneNumberId must be a valid Meta numeric ID' });
  if (!displayNumber || !/^\+?[0-9][0-9\s().-]{6,20}$/.test(displayNumber)) return res.status(400).json({ error: 'displayNumber must be a valid phone number' });
  const wabaId = body.wabaId ? String(body.wabaId).trim() : null;
  if (wabaId && !/^\d{5,30}$/.test(wabaId)) return res.status(400).json({ error: 'wabaId must be a valid Meta numeric ID' });
  try {
    const created = await employeeWhatsAppNumbers.create({ employeeId, phoneNumberId, wabaId, displayNumber });
    res.status(201).json({ number: created });
  } catch (err) {
    if (/unique|already exists|duplicate/i.test((err as Error).message)) return res.status(409).json({ error: 'This Meta Phone Number ID is already registered' });
    throw err;
  }
});

whatsappRouter.post('/numbers/:id/verify', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can verify WhatsApp numbers' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const number = await employeeWhatsAppNumbers.get(id);
  if (!number) return res.status(404).json({ error: 'WhatsApp number not found' });
  try {
    const verified = await whatsapp.verifyMetaPhoneNumber(number.phoneNumberId);
    const updated = await employeeWhatsAppNumbers.markVerified(id);
    await activity.log({ subjectType: 'whatsapp_number', subjectId: id, actor: 'owner', action: 'whatsapp_number_verified', detail: { phoneNumberId: verified.id, displayNumber: verified.display_phone_number || number.displayNumber, qualityRating: verified.quality_rating || null } }).catch((logError) => console.error('[WhatsApp] number verification audit log failed:', (logError as Error).message));
    res.json({ ok: true, number: updated, meta: verified });
  } catch (err) {
    await employeeWhatsAppNumbers.markVerificationFailed(id).catch(() => {});
    res.status(400).json({ error: (err as Error).message || 'Meta phone verification failed' });
  }
});

whatsappRouter.patch('/numbers/:id', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can manage WhatsApp numbers' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const number = await employeeWhatsAppNumbers.get(id);
  if (!number) return res.status(404).json({ error: 'WhatsApp number not found' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(body, 'wabaId')) {
    const wabaId = body.wabaId === null ? null : String(body.wabaId || '').trim();
    if (wabaId && !/^\d{5,30}$/.test(wabaId)) return res.status(400).json({ error: 'wabaId must be a valid Meta numeric ID' });
    const updated = await employeeWhatsAppNumbers.updateWabaId(id, wabaId);
    return res.json({ number: updated });
  }
  const status = String(body.connectionStatus || body.status || '').trim().toLowerCase();
  if (status === 'disconnected') {
    await employeeWhatsAppNumbers.markDisconnected(id);
    return res.json({ number: await employeeWhatsAppNumbers.get(id) });
  }
  return res.status(400).json({ error: "Only 'disconnected' or a WABA ID update is allowed. Use Verify with Meta to mark a number connected." });
});

whatsappRouter.post('/numbers/:id/sync-waba', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can manage WhatsApp numbers' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const number = await employeeWhatsAppNumbers.get(id);
  if (!number) return res.status(404).json({ error: 'WhatsApp number not found' });
  try {
    const wabaId = await whatsapp.fetchMetaWabaId(number.phoneNumberId);
    const updated = await employeeWhatsAppNumbers.updateWabaId(id, wabaId);
    await activity.log({ subjectType: 'whatsapp_number', subjectId: id, actor: 'owner', action: 'whatsapp_number_verified', detail: { phoneNumberId: number.phoneNumberId, wabaId } }).catch(() => {});
    res.json({ number: updated, wabaId });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message || 'Could not retrieve WABA ID from Meta' });
  }
});

whatsappRouter.post('/numbers/:id/use-env-waba', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can manage WhatsApp numbers' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const number = await employeeWhatsAppNumbers.get(id);
  if (!number) return res.status(404).json({ error: 'WhatsApp number not found' });
  const wabaId = String(process.env.WA_WABA_ID || '').trim();
  if (!/^\d{5,30}$/.test(wabaId)) return res.status(400).json({ error: 'WA_WABA_ID is not configured with a valid Meta numeric ID' });
  const updated = await employeeWhatsAppNumbers.updateWabaId(id, wabaId);
  await activity.log({ subjectType: 'whatsapp_number', subjectId: id, actor: 'owner', action: 'whatsapp_number_verified', detail: { phoneNumberId: number.phoneNumberId, wabaId } }).catch(() => {});
  res.json({ number: updated, wabaId });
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
  const offset = typeof req.query.offset === 'string' ? Number(req.query.offset) : 0;
  const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 300) : 100;
  const safeOffset = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
  // Sales and operations roles have whatsapp.read and share one team inbox.
  // Customer assignment remains an ownership/follow-up field, not a privacy wall.
  if (session.isAdmin || session.employeeId) return res.json({ conversations: await whatsappConversations.listAll(safeLimit, safeOffset) });
  return res.status(403).json({ error: 'Forbidden' });
});

whatsappRouter.post('/conversations/:id/read', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin && !session.employeeId) return res.status(403).json({ error: 'Forbidden' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.markRead(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  res.json({ conversation });
});

whatsappRouter.get('/conversations/:id', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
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
  const messages = await whatsappInbox.list({ phone: conversation.customerPhone, phoneNumberId: conversation.phoneNumberId, limit: 300 });
  res.json({ conversation, messages: messages.reverse() });
});

async function sendManualWhatsAppReply(req: Request, res: any, input: {
  conversation: NonNullable<Awaited<ReturnType<typeof whatsappConversations.get>>>;
  session: any;
  messageType: 'text' | 'template';
  body: string;
  payload: Record<string, unknown>;
  send: () => Promise<any>;
}) {
  const { conversation, session, messageType, body, payload, send } = input;
  const idempotencyKey = String(req.header('Idempotency-Key') || '').trim();
  if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) return res.status(400).json({ error: 'A valid Idempotency-Key header is required' });
  const storedPayload = { messageType, body, ...payload };
  const created = await whatsappManualSends.createOrGet({
    idempotencyKey, conversationId: conversation.id, employeeId: session.employeeId ?? null,
    phoneNumberId: conversation.phoneNumberId!, recipientPhone: conversation.customerPhone,
    messageType, payload: storedPayload,
  });
  let event = created.event;
  if (!created.inserted) {
    if (event.conversationId !== conversation.id || event.phoneNumberId !== conversation.phoneNumberId || event.recipientPhone !== conversation.customerPhone || event.payload !== JSON.stringify(storedPayload)) {
      return res.status(409).json({ error: 'Idempotency-Key was already used for a different message' });
    }
    if (event.status === 'SENT') return res.status(200).json({ ok: true, duplicate: true, status: 'SENT', wamid: event.wamid });
    if (event.status === 'FAILED') {
      if (!await whatsappManualSends.retryDefiniteFailure(event.id, idempotencyKey)) return res.status(409).json({ error: 'Message is already being retried', code: 'send_in_progress' });
    } else {
      return res.status(409).json({ error: 'Message outcome is not confirmed. Review the conversation before sending again.', code: 'send_outcome_unknown', status: event.status });
    }
  }

  let sent: any;
  try {
    sent = await send();
  } catch (err) {
    const message = (err as Error)?.message || 'WhatsApp send failed';
    if (err instanceof whatsapp.WhatsAppApiError || message === 'WhatsApp not configured') {
      await whatsappManualSends.markFailed(event.id, idempotencyKey, message);
      return res.status(502).json({ error: message, definiteFailure: true });
    }
    await whatsappManualSends.markAmbiguous(event.id, idempotencyKey, message).catch(() => {});
    return res.status(202).json({ ok: false, ambiguous: true, error: message, code: 'send_outcome_unknown' });
  }

  const wamid = String(sent?.messages?.[0]?.id || '');
  if (!wamid) {
    await whatsappManualSends.markAmbiguous(event.id, idempotencyKey, 'Meta accepted the request without returning a message ID').catch(() => {});
    return res.status(202).json({ ok: false, ambiguous: true, code: 'send_outcome_unknown' });
  }
  try {
    if (!await whatsappManualSends.markSent(event.id, idempotencyKey, wamid)) throw new Error('Manual send idempotency record could not be marked SENT');
  } catch (err) {
    await whatsappManualSends.markAmbiguous(event.id, idempotencyKey, `Meta accepted ${wamid}; local persistence failed: ${(err as Error).message}`, wamid).catch(() => {});
    return res.status(202).json({ ok: false, ambiguous: true, code: 'send_outcome_unknown', wamid });
  }

  let recorded: unknown = null;
  let historySaved = true;
  try {
    recorded = await whatsappInbox.record({ wamid, phone: conversation.customerPhone, direction: 'outbound', messageType, body, status: 'sent', phoneNumberId: conversation.phoneNumberId, employeeId: session.employeeId ?? conversation.employeeId });
  } catch (err) {
    historySaved = false;
    console.error('[WhatsApp] Meta accepted a manual reply but inbox persistence failed:', (err as Error).message);
  }
  await whatsappConversations.setHandlingMode(conversation.id, 'human', session.isAdmin ? 'admin' : `employee:${session.employeeId}`).catch((err) => console.error('[WhatsApp] could not set human handling mode:', (err as Error).message));
  await activity.log({ subjectType: 'whatsapp_conversation', subjectId: conversation.id, actor: session.isAdmin ? 'owner' : `employee:${session.employeeId}`, action: messageType === 'template' ? 'manual_whatsapp_template_sent' : 'manual_whatsapp_reply_sent', detail: { phoneNumberId: conversation.phoneNumberId, wamid, historySaved } }).catch((err) => console.error('[WhatsApp] could not log manual send activity:', (err as Error).message));
  return res.status(201).json({ ok: true, message: recorded, sent, wamid, historySaved, idempotencyKey });
}

// Manual reply through the conversation's selected WhatsApp number. Any
// authorized sales/operations employee can work the shared inbox.
whatsappRouter.post('/conversations/:id/reply', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (!conversation.phoneNumberId) return res.status(400).json({ error: 'No WhatsApp number is assigned to this conversation' });
  let number = await employeeWhatsAppNumbers.getByPhoneNumberId(conversation.phoneNumberId);
  if (!number || number.connectionStatus !== 'connected' || number.verificationStatus !== 'verified') {
    const registeredNumbers = await employeeWhatsAppNumbers.listAll();
    number = registeredNumbers.find((candidate) => candidate.connectionStatus === 'connected' && candidate.verificationStatus === 'verified') || null;
  }
  if (!number) return res.status(400).json({ error: 'No verified and connected WhatsApp number is registered in the CRM. Verify the business number in Meta first.' });
  const senderPhoneNumberId = number.phoneNumberId;
  const conversationWithSender = senderPhoneNumberId === conversation.phoneNumberId ? conversation : { ...conversation, phoneNumberId: senderPhoneNumberId };
  const body = (req.body ?? {}) as Record<string, unknown>;
  const text = String(body.body || '').trim();
  if (!text) return res.status(400).json({ error: 'Message body is required' });
  if (!await isWhatsAppServiceWindowOpen(conversation.customerPhone, conversation.phoneNumberId)) {
    return res.status(409).json({ error: 'The 24-hour WhatsApp service window is closed. Send an approved template instead.', code: 'whatsapp_template_required' });
  }
  return sendManualWhatsAppReply(req, res, { conversation: conversationWithSender, session, messageType: 'text', body: text, payload: { body: text }, send: () => whatsapp.sendText(conversation.customerPhone, text, senderPhoneNumberId) });
});

// Approved template reply is available even when the 24-hour service window is closed.
whatsappRouter.post('/conversations/:id/template', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (!conversation.phoneNumberId) return res.status(400).json({ error: 'No WhatsApp number is assigned to this conversation' });
  let number = await employeeWhatsAppNumbers.getByPhoneNumberId(conversation.phoneNumberId);
  if (!number || number.connectionStatus !== 'connected' || number.verificationStatus !== 'verified') {
    const registeredNumbers = await employeeWhatsAppNumbers.listAll();
    number = registeredNumbers.find((candidate) => candidate.connectionStatus === 'connected' && candidate.verificationStatus === 'verified') || null;
  }
  if (!number) return res.status(400).json({ error: 'No verified and connected WhatsApp number is registered in the CRM. Verify the business number in Meta first.' });
  const senderPhoneNumberId = number.phoneNumberId;
  const conversationWithSender = senderPhoneNumberId === conversation.phoneNumberId ? conversation : { ...conversation, phoneNumberId: senderPhoneNumberId };
  const body = (req.body ?? {}) as Record<string, unknown>;
  const name = String(body.name || '').trim();
  const language = String(body.language || 'en').trim() || 'en';
  const parameters = Array.isArray(body.parameters) ? body.parameters.map((value) => String(value ?? '')) : [];
  if (!name) return res.status(400).json({ error: 'Template name is required' });
  const template = await sql.get<{ name: string; language: string; status: string; parameter_count: number }>(
    'SELECT name, language, status, parameter_count FROM whatsapp_templates WHERE name=? AND language=?', [name, language],
  );
  if (!template || template.status !== 'APPROVED') return res.status(400).json({ error: 'Template is not locally marked APPROVED. Verify approval in Meta first.' });
  if (parameters.length !== Number(template.parameter_count || 0)) return res.status(400).json({ error: `Template requires exactly ${Number(template.parameter_count || 0)} body parameter(s)` });
  const summary = `Template ${name} (${language})${parameters.length ? ` — ${parameters.join(' | ')}` : ''}`;
  return sendManualWhatsAppReply(req, res, { conversation: conversationWithSender, session, messageType: 'template', body: summary, payload: { name, language, parameters }, send: () => whatsapp.sendTemplate(conversation.customerPhone, name, language, parameters, senderPhoneNumberId) });
});

// Explicit AI/human handling control.
whatsappRouter.patch('/conversations/:id/handling', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const mode = String(body.mode || '').trim();
  if (mode !== 'ai' && mode !== 'human') return res.status(400).json({ error: "mode must be 'ai' or 'human'" });
  const actor = session.isAdmin ? 'admin' : `employee:${session.employeeId}`;
  const updated = await whatsappConversations.setHandlingMode(id, mode, actor);
  await activity.log({ subjectType: 'whatsapp_conversation', subjectId: id, actor, action: mode === 'human' ? 'human_takeover' : 'ai_resumed', toState: mode });
  res.json({ conversation: updated });
});
