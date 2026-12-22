import { Router, type Request, type Response, type NextFunction } from 'express';
import crypto from 'node:crypto';
import multer from 'multer';
import * as whatsapp from '../services/whatsapp';
import { sendOutbound } from '../services/whatsapp-outbound';
import { whatsappOutboundIntents } from '../db/whatsapp-outbound-intents';
import { processWhatsAppWebhookEvent } from '../services/whatsapp-webhook-processor';
import { whatsappWebhookEvents } from '../db/whatsapp-webhook-events';
import { whatsappManualSends } from '../db/whatsapp-manual-sends';
import { requireAdmin } from '../middleware/require-admin';
import { whatsappInbox } from '../db/whatsapp-inbox';
import { employeeWhatsAppNumbers, isNumberReadyForCloudApi, numberRegistrationState, whatsappNumberMissingSteps, type EmployeeWhatsAppNumber } from '../db/employee-whatsapp-numbers';
import {
  coexistenceEnabled,
  embeddedSignupVersion,
  embeddedSignupVersionSetting,
  isCoexistenceOnboardingState,
  parseEmbeddedSignupSessionEvent,
} from '../services/whatsapp-coexistence';
import { employees } from '../db/employees';
import { whatsappConversations, whatsappConversationNotes } from '../db/whatsapp-conversations';
import { activity } from '../db/activity';
import { brokerApplications } from '../db/broker-applications';
import { customerRoles } from '../db/customer-roles';
import { customers } from '../db/customers';
import { sql } from '../db/connection';
import { whatsappInboxEvents } from '../db/whatsapp-inbox-events';
import { whatsappPhoneVariants, compactPhoneSql } from '../lib/whatsapp-phone';
import { isWithinWindow } from '../lib/database-time';
import { publishWhatsAppInboxEvent } from '../lib/whatsapp-broadcast';
import { whatsappLabels } from '../db/whatsapp-labels';
import { detectMediaKind, storeMediaBuffer, readStoredMedia, validateOutboundMedia } from '../services/whatsapp-media-store';
import { hasPermission } from '../services/employee-access';
import { resolvePrincipal, isOwner, type AuthPrincipal } from '../services/auth-principal';
import { canAccessCentralInbox, canViewConversation } from '../services/access-policy';
import {
  redactConversationForPrincipal,
  redactConversationListForPrincipal,
  redactMessageForPrincipal,
  redactMessagesForPrincipal,
} from '../services/redaction';
import { resolveWhatsAppSenderForPhoneNumberId } from '../services/whatsapp-sender';
import { canDeliverInboxEvent, redactInboxEventForPrincipal } from '../services/whatsapp-event-scope';
import {
  classifyWhatsAppError,
  logWhatsAppDiagnostic,
  logWhatsAppTokenSaveDiagnostic,
  type WhatsAppTokenSaveDiagnosticEvent,
  type WhatsAppTokenSavePhase,
} from '../lib/whatsapp-diagnostics';

export const whatsappRouter = Router();

/** Fields required for coexistence webhooks; applied only when the feature is enabled. */
const COEXISTENCE_WEBHOOK_FIELDS = [
  'messages',
  'account_update',
  'history',
  'smb_app_state_sync',
  'smb_message_echoes',
];

function maskDiagnosticPath(path: string): string {
  // Mask long digit runs (possible phone numbers) while keeping small numeric IDs readable.
  return path.replace(/\d{7,}/g, '[redacted]');
}

whatsappRouter.use((req, res, next) => {
  const startedAt = Date.now();
  let dbMs = 0;
  (res.locals as any).waDiag = {
    addDbMs(ms: number) {
      if (Number.isFinite(ms) && ms > 0) dbMs += ms;
    },
  };

  res.on('finish', () => {
    // SSE streams are long-lived by design; skip duration-as-SLA noise for the
    // stream itself (connection close is expected) but still log final status.
    const routePath = req.baseUrl + (req.route?.path || req.path || '');
    logWhatsAppDiagnostic({
      endpoint: maskDiagnosticPath(routePath),
      method: req.method,
      status: res.statusCode,
      durationMs: Date.now() - startedAt,
      dbMs: dbMs > 0 ? dbMs : undefined,
      errorCategory: res.statusCode >= 400 ? classifyWhatsAppError(undefined, res.statusCode) : undefined,
      ok: res.statusCode < 400,
    });
  });

  next();
});

/** Log the unsigned-webhook warning once, not on every delivery. */
let warnedUnsigned = false;

const waUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 16 * 1024 * 1024, files: 1 },
});

function actorLabel(session: any) {
  return session?.isAdmin ? 'admin' : `employee:${session?.employeeId ?? 'unknown'}`;
}

function canWriteWhatsApp(session: any) {
  return Boolean(session?.isAdmin || (session?.employeeRole && hasPermission(session.employeeRole, 'whatsapp.write')));
}

async function resolveReplyTarget(conversationId: number, raw: unknown) {
  const replyToMessageId = Number(raw);
  if (!Number.isSafeInteger(replyToMessageId) || replyToMessageId <= 0) return { ok: true as const, value: null };
  const target = await whatsappInbox.findByIdInConversation(conversationId, replyToMessageId);
  if (!target) return { ok: false as const, status: 400, error: 'Reply target message was not found in this conversation' };
  if (!target.wamid) return { ok: false as const, status: 409, error: 'Reply target message is not available for WhatsApp reply context' };
  return {
    ok: true as const,
    value: {
      replyToMessageId: target.id,
      replyToWamid: target.wamid,
      replyToPreview: (target.body || `[${target.messageType}]`).slice(0, 160),
    },
  };
}

type WhatsAppSenderNumber = NonNullable<Awaited<ReturnType<typeof employeeWhatsAppNumbers.get>>>;

function principalFor(req: Request): AuthPrincipal | null {
  return resolvePrincipal((req as any).session);
}

function denyFor(decision: { status: 403 | 404; reason: string }, res: any) {
  return res.status(decision.status).json({ error: decision.reason });
}

/** Read access to the central inbox: owner or non-sales roles with whatsapp.read; sales are scoped below. */
function canReadInbox(principal: AuthPrincipal | null): boolean {
  return canAccessCentralInbox(principal) || (principal?.type === 'employee' && principal.role === 'sales');
}

/**
 * Mutations require the owner or the employee explicitly attributed as the
 * customer's original source seller. Support and operations are read-only; an
 * operational assignment/transfer never grants conversation authority.
 */
function canManageConversation(principal: AuthPrincipal | null, conversation: WhatsAppSenderConversation): boolean {
  if (isOwner(principal)) return true;
  if (!principal || principal.type !== 'employee' || principal.role !== 'sales') return false;
  const source = conversation.originalSourceSellerEmployeeId;
  return Number.isSafeInteger(source) && source === principal.employeeId;
}

type WhatsAppSenderConversation = NonNullable<Awaited<ReturnType<typeof whatsappConversations.get>>>;

/**
 * The 24-hour policy is a property of the customer thread, not of whichever
 * Phone Number ID happens to be stored on the conversation. The number itself is
 * never rewritten; a missing/unregistered number fails closed instead.
 */
async function isWhatsAppServiceWindowOpen(conversation: { id: number; customerPhone: string }): Promise<boolean> {
  const conversationId = Number(conversation?.id);
  if (!Number.isSafeInteger(conversationId) || conversationId <= 0) return false;
  const row = await sql.get<{ created_at: string }>(
    `SELECT created_at FROM whatsapp_messages WHERE conversation_id=? AND direction='inbound' ORDER BY created_at DESC, id DESC LIMIT 1`,
    [conversationId],
  );
  if (row?.created_at) return isWithinWindow(row.created_at, 24 * 60 * 60 * 1000);

  // Messages stored before `conversation_id` existed are still part of the same
  // customer thread. Match them by phone rather than refusing a reply the
  // customer is still allowed to receive.
  const variants = whatsappPhoneVariants(conversation.customerPhone);
  if (!variants.length) return false;
  const legacy = await sql.get<{ created_at: string }>(
    `SELECT created_at FROM whatsapp_messages WHERE ${compactPhoneSql()} IN (${variants.map(() => '?').join(',')}) AND direction='inbound' ORDER BY created_at DESC, id DESC LIMIT 1`,
    [...variants],
  );
  if (!legacy?.created_at) return false;
  return isWithinWindow(legacy.created_at, 24 * 60 * 60 * 1000);
}

/**
 * Resolves the number that must actually send this reply. No silent fallback:
 * the conversation's exact receiving Phone Number ID is the only candidate.
 */
async function resolveWhatsAppSender(conversation: WhatsAppSenderConversation): Promise<
  { ok: true; number: WhatsAppSenderNumber; token: string; tokenSource: 'number' | 'global-fallback' } |
  { ok: false; status: number; error: string; code: string; details?: Record<string, unknown> }
> {
  return resolveWhatsAppSenderForPhoneNumberId(conversation.phoneNumberId);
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
    // The processor appends its own durable Inbox event once the payload has
    // been processed, so a cron retry fans out exactly like a live delivery.
    if (inserted) await processWhatsAppWebhookEvent(event.id);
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
  const connectedNumbers = registeredNumbers.filter(isNumberReadyForCloudApi).length;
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
    catch (err) { subscriptionError = whatsapp.redactWhatsappSecrets(err); }
  } else {
    subscriptionError = 'No WABA ID is configured';
  }
  res.json({
    configured: whatsapp.isConfigured(),
    signatureConfigured: whatsapp.signatureConfigured(),
    registeredNumbers: numbers.length,
    connectedNumbers: numbers.filter(isNumberReadyForCloudApi).length,
    wabaIdPresent: Boolean(wabaId),
    subscribedApps,
    subscriptionError
  });
});

// Events whose worker stopped or whose reply outcome was uncertain are never
// replayed automatically. Only the owner can close the review item; a new reply
// must be sent manually from the conversation after checking the inbox/Meta.
whatsappRouter.get('/diagnostics/meta/webhook', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can view WhatsApp diagnostics' });
  const numbers = await employeeWhatsAppNumbers.listAll();
  const wabaId = numbers.find((n) => n.wabaId)?.wabaId || String(process.env.WA_WABA_ID || '').trim() || null;
  try {
    res.json(await whatsapp.fetchMetaWebhookDiagnostics(wabaId));
  } catch (err) {
    res.status(502).json({ error: whatsapp.redactWhatsappSecrets(err) || 'Meta webhook diagnostics failed' });
  }
});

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

// Server-sent events for authenticated Inbox clients.
//
// The stream tails the durable `whatsapp_inbox_events` table instead of an
// in-process client registry. On Vercel the webhook and this response are
// normally served by different function instances, so an in-memory broadcast
// would drop almost every real event. `Last-Event-ID` (native reconnect) and
// `lastEventId` (our manual reconnect) both resume without replaying or
// skipping messages.
whatsappRouter.get('/events', requireAdmin, async (req, res) => {
  const principal = principalFor(req);
  if (!canReadInbox(principal)) return res.status(403).json({ error: 'This role has no access to the WhatsApp inbox' });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let closed = false;
  let pollTimer: NodeJS.Timeout | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  let lifetime: NodeJS.Timeout | null = null;

  const write = (chunk: string): boolean => {
    if (closed) return false;
    try { res.write(chunk); return true; }
    catch { cleanup(); return false; }
  };

  function cleanup() {
    if (closed) return;
    closed = true;
    if (pollTimer) clearTimeout(pollTimer);
    if (heartbeat) clearInterval(heartbeat);
    if (lifetime) clearTimeout(lifetime);
    try { res.end(); } catch { /* client already gone */ }
  }

  const requested = String(req.query.lastEventId || req.headers['last-event-id'] || '').trim();
  let cursor = 0;
  if (/^\d+$/.test(requested)) {
    cursor = Number(requested);
  } else {
    try { cursor = await whatsappInboxEvents.latestId(); }
    catch (err) { console.error('[WhatsApp] could not read Inbox event cursor:', (err as Error)?.message || 'unknown error'); }
  }

  write('retry: 3000\n\n');
  write(`id: ${cursor}\nevent: ready\ndata: ${JSON.stringify({ cursor })}\n\n`);

  // Conversations are cached per stream: authorization is decided from the
  // immutable source seller on the linked Customer, never from event contents.
  const conversationCache = new Map<number, WhatsAppSenderConversation | null>();
  const conversationFor = async (id: number): Promise<WhatsAppSenderConversation | null> => {
    if (conversationCache.has(id)) return conversationCache.get(id) ?? null;
    const conversation = await whatsappConversations.get(id);
    conversationCache.set(id, conversation);
    return conversation;
  };

  const poll = async () => {
    if (closed) return;
    try {
      const events = await whatsappInboxEvents.after(cursor, 50);
      for (const event of events) {
        if (closed) return;
        cursor = event.id;
        const payload = event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
          ? event.payload as Record<string, unknown>
          : {};
        const conversation = event.conversationId != null ? await conversationFor(Number(event.conversationId)) : null;
        if (!canDeliverInboxEvent(principal, { conversationId: event.conversationId ?? null, payload }, conversation)) continue;
        const scoped = redactInboxEventForPrincipal(
          { ...payload, id: event.id, eventType: event.eventType, reason: event.reason, conversationId: event.conversationId, createdAt: event.createdAt },
          principal,
        );
        if (!write(`id: ${event.id}\ndata: ${JSON.stringify(scoped)}\n\n`)) return;
      }
    } catch (err) {
      // Keep the connection alive and let the client's polling fallback cover
      // the gap; a transient database error must not tear down the Inbox.
      write(`event: warning\ndata: ${JSON.stringify({ message: 'Realtime feed temporarily unavailable' })}\n\n`);
    }
    if (!closed) pollTimer = setTimeout(poll, 1500);
  };

  heartbeat = setInterval(() => { write(': heartbeat\n\n'); }, 15000);
  // Vercel stops this function at 60s. Close one step earlier and let the
  // browser reconnect from the last delivered id.
  lifetime = setTimeout(() => {
    write('event: bye\ndata: {}\n\n');
    cleanup();
  }, 55000);

  req.on('close', cleanup);
  req.on('error', cleanup);
  poll();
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
  const startedDb = Date.now();
  const rows = await sql.all('SELECT * FROM whatsapp_templates ORDER BY name, language');
  (res.locals as any).waDiag?.addDbMs(Date.now() - startedDb);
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
    const principal = principalFor(req);
    if (!canReadInbox(principal)) return res.status(403).json({ error: 'This role has no access to the WhatsApp inbox' });
    const phone = typeof req.query.phone === 'string' ? req.query.phone.trim() : undefined;
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 300) return res.status(400).json({ error: 'Invalid limit' });
    const dbStarted = Date.now();
    const conversationIds = principal?.type === 'employee' && principal.role === 'sales'
      ? (await whatsappConversations.listAll(300, 0, principal.employeeId)).map((conversation) => conversation.id)
      : undefined;
    const messages = await whatsappInbox.list({ phone, limit, conversationIds });
    (res.locals as any).waDiag?.addDbMs(Date.now() - dbStarted);
    res.json({ messages: redactMessagesForPrincipal(messages as unknown as Record<string, unknown>[], principal) });
  } catch (error) { next(error); }
});// Owner-only employee WhatsApp number registry (Phase 17B foundation).
function publicWhatsAppNumber<T extends { metaAccessToken?: string | null; metaAccessTokenStored?: boolean } | null | undefined>(n: T) {
  if (!n || typeof n !== 'object') return n;
  const { metaAccessToken: _metaAccessToken, metaAccessTokenStored, ...rest } = n as any;
  return {
    ...rest,
    // Boolean only; never expose token material.
    hasToken: Boolean(metaAccessTokenStored) || (typeof _metaAccessToken === 'string' && _metaAccessToken.trim().length > 0),
  };
}

function numberWithRegistrationState(n: EmployeeWhatsAppNumber | null | undefined) {
  if (!n) return n;
  return {
    ...publicWhatsAppNumber(n),
    registrationState: numberRegistrationState(n),
    readyForSending: isNumberReadyForCloudApi(n),
    missingSteps: whatsappNumberMissingSteps(n),
  };
}

whatsappRouter.get('/numbers', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  const startedDb = Date.now();
  if (session.isAdmin) {
    const numbers = await employeeWhatsAppNumbers.listAll();
    (res.locals as any).waDiag?.addDbMs(Date.now() - startedDb);
    return res.json({ numbers: numbers.map(numberWithRegistrationState) });
  }
  if (session.employeeId) {
    const numbers = await employeeWhatsAppNumbers.listForEmployee(session.employeeId);
    (res.locals as any).waDiag?.addDbMs(Date.now() - startedDb);
    return res.json({ numbers: numbers.map(numberWithRegistrationState) });
  }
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
    res.status(201).json({ number: publicWhatsAppNumber(created) });
  } catch (err) {
    if (/unique|already exists|duplicate/i.test((err as Error).message)) return res.status(409).json({ error: 'This Meta Phone Number ID is already registered' });
    throw err;
  }
});

whatsappRouter.get('/embedded-signup/config', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can configure WhatsApp Embedded Signup' });

  res.json({
    appId: String(process.env.WA_APP_ID || process.env.WA_FB_APP_ID || '').trim() || null,
    configId: String(process.env.WA_EMBEDDED_SIGNUP_CONFIG_ID || process.env.WA_FB_EMBEDDED_SIGNUP_CONFIG_ID || '').trim() || null,
    graphApiVersion: String(process.env.WA_API_VERSION || 'v26.0').trim(),
    embeddedSignupVersion: embeddedSignupVersion(),
    embeddedSignupVersionWarning: embeddedSignupVersionSetting().invalidValue
      ? 'WA_EMBEDDED_SIGNUP_VERSION must be v4 or v5; using v4'
      : null,
    coexistenceEnabled: coexistenceEnabled(),
  });
});

whatsappRouter.post('/numbers/embedded-signup/complete', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can complete WhatsApp Embedded Signup' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const code = String(body.code || '').trim();
  const wabaId = String(body.wabaId || '').trim();
  const phoneNumberId = String(body.phoneNumberId || '').trim();
  const displayNumber = String(body.displayNumber || '').trim();
  const pin = String(body.pin || '').trim();
  const rawEmployeeId = body.employeeId;

  if (!code) return res.status(400).json({ error: 'Embedded Signup authorization code is required' });
  if (!/^\d{5,30}$/.test(wabaId)) return res.status(400).json({ error: 'A valid WhatsApp Business Account ID is required' });
  if (!/^\d{5,30}$/.test(phoneNumberId)) return res.status(400).json({ error: 'A valid Meta Phone Number ID is required' });
  if (!displayNumber || !/^\+?[0-9][0-9\s().-]{6,20}$/.test(displayNumber)) return res.status(400).json({ error: 'A valid display phone number is required' });

  const coexistenceOn = coexistenceEnabled();
  const version = embeddedSignupVersion();
  let sessionHint: ReturnType<typeof parseEmbeddedSignupSessionEvent> | null = null;
  if (coexistenceOn) {
    if (!body.signupSession) return res.status(400).json({ error: 'Embedded Signup session response is required when coexistence support is enabled' });
    try {
      sessionHint = parseEmbeddedSignupSessionEvent(version, body.signupSession);
    } catch {
      // Never echo the untrusted payload back to the client or into logs.
      return res.status(400).json({ error: 'Invalid Embedded Signup session response' });
    }
    if (sessionHint.phoneNumberId !== phoneNumberId || sessionHint.messagingAccountId !== wabaId) {
      return res.status(400).json({ error: 'Embedded Signup session IDs do not match the selected number' });
    }
  }

  const businessAppOnboarding = Boolean(coexistenceOn && sessionHint?.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING');
  // Standalone Cloud API still requires the owner-supplied PIN. Coexistence
  // onboarding skips it only after the server validates Meta's response below.
  if (!businessAppOnboarding && !/^\d{6}$/.test(pin)) {
    return res.status(400).json({ error: 'A 6-digit registration PIN is required' });
  }

  let employeeId: number | null = null;
  if (rawEmployeeId !== undefined && rawEmployeeId !== null && String(rawEmployeeId).trim() !== '') {
    employeeId = Number(rawEmployeeId);
    if (!Number.isSafeInteger(employeeId) || employeeId <= 0) return res.status(400).json({ error: 'employeeId must be a positive integer or omitted for a shared number' });
    const employee = await employees.getById(employeeId);
    if (!employee || employee.status !== 'active') return res.status(400).json({ error: 'Select an active employee' });
  }

  const steps: Record<string, 'pending' | 'ok' | 'failed' | 'skipped'> = {
    exchangeToken: 'pending',
    subscribeWaba: 'pending',
    saveNumber: 'pending',
    storeToken: 'pending',
    verifyNumber: 'pending',
    coexistenceOnboarding: coexistenceOn ? 'pending' : 'skipped',
    registerNumber: 'pending',
    connectNumber: 'pending',
  };

  let accessToken = '';
  let numberRow = await employeeWhatsAppNumbers.getByPhoneNumberId(phoneNumberId);
  if (numberRow) {
    const state = numberRow.onboardingState;
    if (isCoexistenceOnboardingState(state) || state === 'disconnected' || state === 'error_needs_owner_action' || state === 'migration_registration_required') {
      return res.status(409).json({ error: 'This number is in a coexistence or recovery state. A documented owner recovery path is required before re-onboarding.', number: numberWithRegistrationState(numberRow) });
    }
  }
  try {
    // 1) Exchange code for a business access token (server-side only).
    const exchanged = await whatsapp.exchangeEmbeddedSignupTokenCode({ code });
    accessToken = exchanged.access_token;
    steps.exchangeToken = 'ok';

    // 2) Subscribe the selected WABA to our app. Coexistence fields are added
    // only when the owner has explicitly enabled the feature.
    await whatsapp.subscribeWhatsAppBusinessAccountToApp({
      wabaId,
      accessToken,
      ...(coexistenceOn ? { fields: COEXISTENCE_WEBHOOK_FIELDS } : {}),
    });
    steps.subscribeWaba = 'ok';

    // 3) Persist/update local number configuration.
    if (numberRow) {
      await employeeWhatsAppNumbers.updateWabaId(numberRow.id, wabaId);
      // Keep display number current if it changed.
      await sql.run(`UPDATE employee_whatsapp_numbers SET display_number=?, employee_id=?, updated_at=${sql.nowExpr} WHERE id=?`, [displayNumber, employeeId, numberRow.id]);
      numberRow = await employeeWhatsAppNumbers.get(numberRow.id);
    } else {
      numberRow = await employeeWhatsAppNumbers.create({ employeeId, phoneNumberId, wabaId, displayNumber });
    }
    steps.saveNumber = 'ok';

    // 4) Persist token securely (never returned to client).
    await employeeWhatsAppNumbers.storeMetaAccessToken(numberRow!.id, accessToken);
    steps.storeToken = 'ok';

    // 5) Verify with Meta using the exchanged business token. This is the only
    // source of `is_on_biz_app`; the client's session hint never sets state.
    const verified = coexistenceOn
      ? await whatsapp.verifyMetaPhoneNumber(phoneNumberId, accessToken)
      : await whatsapp.verifyMetaPhoneNumber(phoneNumberId);
    await employeeWhatsAppNumbers.markVerified(numberRow!.id);
    await activity.log({ subjectType: 'whatsapp_number', subjectId: numberRow!.id, actor: 'owner', action: 'whatsapp_number_verified', detail: { phoneNumberId, wabaId, displayNumber: verified.display_phone_number || displayNumber, source: 'embedded_signup' } }).catch(() => {});
    steps.verifyNumber = 'ok';

    const metaEvidence = {
      isOnBusinessApp: verified.is_on_biz_app === true || String(verified.is_on_biz_app).toLowerCase() === 'true',
      platformType: verified.platform_type ? String(verified.platform_type) : null,
    };

    if (coexistenceOn) {
      if (metaEvidence.isOnBusinessApp && !businessAppOnboarding) {
        await employeeWhatsAppNumbers.markBusinessAppActive(numberRow!.id, metaEvidence);
        throw new Error('Meta confirmed this number is active in WhatsApp Business App; owner review is required before Cloud API registration');
      }
      if (businessAppOnboarding && !metaEvidence.isOnBusinessApp) {
        await employeeWhatsAppNumbers.markNeedsOwnerAction(numberRow!.id, 'COEXISTENCE_META_NOT_ON_BUSINESS_APP');
        throw new Error('Meta did not confirm WhatsApp Business App coexistence; Cloud API registration was not attempted');
      }
      if (businessAppOnboarding && String(metaEvidence.platformType || '').toUpperCase() !== 'CLOUD_API') {
        await employeeWhatsAppNumbers.markBusinessAppActive(numberRow!.id, metaEvidence);
        throw new Error('Meta confirmed WhatsApp Business App but not Cloud API coexistence; owner review is required');
      }
      if (businessAppOnboarding) {
        // Meta validated the supported coexistence path. No PIN is submitted.
        await employeeWhatsAppNumbers.markCoexistencePending(numberRow!.id, metaEvidence);
        await activity.log({ subjectType: 'whatsapp_number', subjectId: numberRow!.id, actor: 'owner', action: 'whatsapp_coexistence_pending', detail: { phoneNumberId, wabaId, source: 'embedded_signup', platformType: metaEvidence.platformType } }).catch(() => {});
        steps.coexistenceOnboarding = 'ok';
        steps.registerNumber = 'skipped';

        const active = await employeeWhatsAppNumbers.markCoexistenceActive(numberRow!.id, metaEvidence);
        await activity.log({ subjectType: 'whatsapp_number', subjectId: numberRow!.id, actor: 'owner', action: 'whatsapp_coexistence_active', detail: { phoneNumberId, wabaId, source: 'embedded_signup' } }).catch(() => {});
        steps.connectNumber = 'ok';
        return res.json({ ok: true, number: numberWithRegistrationState(active), steps });
      }
    }

    // 6) Standalone Cloud API: register with the exchanged business token.
    await whatsapp.registerWhatsAppNumber({ phoneNumberId, pin, accessToken });
    await employeeWhatsAppNumbers.markCloudApiRegistered(numberRow!.id);
    await activity.log({ subjectType: 'whatsapp_number', subjectId: numberRow!.id, actor: 'owner', action: 'whatsapp_number_cloud_api_registered', detail: { phoneNumberId, wabaId, source: 'embedded_signup' } }).catch(() => {});
    steps.registerNumber = 'ok';

    // 7) Connect only after verify + register both succeeded.
    const connected = await employeeWhatsAppNumbers.markConnected(numberRow!.id);
    await activity.log({ subjectType: 'whatsapp_number', subjectId: numberRow!.id, actor: 'owner', action: 'whatsapp_number_connected', detail: { phoneNumberId, wabaId, source: 'embedded_signup' } }).catch(() => {});
    steps.connectNumber = 'ok';

    return res.json({ ok: true, number: numberWithRegistrationState(connected), steps });
  } catch (err) {
    // Mark the first pending step as failed for a clear UI state.
    for (const key of Object.keys(steps) as Array<keyof typeof steps>) {
      if (steps[key] === 'pending') { steps[key] = 'failed'; break; }
    }
    const current = numberRow ? await employeeWhatsAppNumbers.get(numberRow.id) : await employeeWhatsAppNumbers.getByPhoneNumberId(phoneNumberId);
    return res.status(400).json({
      error: (err as Error).message || 'Embedded Signup onboarding failed',
      steps,
      number: numberWithRegistrationState(current),
    });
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
    res.json({ ok: true, number: publicWhatsAppNumber(updated), meta: verified });
  } catch (err) {
    await employeeWhatsAppNumbers.markVerificationFailed(id).catch(() => {});
    res.status(400).json({ error: (err as Error).message || 'Meta phone verification failed' });
  }
});

whatsappRouter.post('/numbers/:id/register', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can register a number for the Cloud API' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const number = await employeeWhatsAppNumbers.get(id);
  if (!number) return res.status(404).json({ error: 'WhatsApp number not found' });
  // Coexistence numbers are already registered with Meta through the Business
  // App. There is no Phase 1 recovery path that safely submits a PIN for them.
  if (isCoexistenceOnboardingState(number.onboardingState) || number.onboardingState === 'disconnected' || number.onboardingState === 'error_needs_owner_action') {
    return res.status(409).json({
      error: 'Manual Cloud API registration is blocked for this coexistence or recovery state. No PIN was submitted.',
      number: numberWithRegistrationState(number),
    });
  }
  // A number can only be registered for the Cloud API after Meta verification.
  // Allow recovery when verified but not Cloud-API-registered (including
  // inconsistent connected-but-unregistered rows).
  if (number.verificationStatus !== 'verified') {
    return res.status(409).json({ error: 'Verify the number with Meta before registering it for the Cloud API' });
  }
  if (number.cloudApiRegistered) {
    return res.status(409).json({ error: 'This number is already registered for the Cloud API. Do not register it again; connect it if needed.' });
  }
  // Prevent reusing a phoneNumberId that belongs to another row.
  const existing = await employeeWhatsAppNumbers.getByPhoneNumberId(number.phoneNumberId);
  if (existing && existing.id !== id) return res.status(409).json({ error: 'This Meta Phone Number ID is already registered' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const pin = String(body.pin || '').trim();
  if (!/^\d{6}$/.test(pin)) return res.status(400).json({ error: 'A 6-digit registration PIN is required' });
  try {
    await whatsapp.registerWhatsAppNumber({ phoneNumberId: number.phoneNumberId, pin });
  } catch (err) {
    // State stays 'verified'; the number is not registered for the Cloud API.
    return res.status(400).json({ error: (err as Error).message || 'Meta number registration failed' });
  }
  const updated = await employeeWhatsAppNumbers.markCloudApiRegistered(id);
  await activity.log({ subjectType: 'whatsapp_number', subjectId: id, actor: 'owner', action: 'whatsapp_number_cloud_api_registered', detail: { phoneNumberId: number.phoneNumberId } }).catch((logError) => console.error('[WhatsApp] number Cloud API registration audit log failed:', (logError as Error).message));
  const stateNumber = updated ? { ...publicWhatsAppNumber(updated), registrationState: numberRegistrationState(updated) } : updated;
  return res.json({ ok: true, number: stateNumber });
});

type TokenSaveLog = (
  phase: WhatsAppTokenSavePhase,
  extra?: Partial<Pick<WhatsAppTokenSaveDiagnosticEvent, 'phaseDurationMs' | 'result' | 'status' | 'errorCategory'>>,
) => void;

/** Lifecycle diagnostics for token saves; attached before auth so aborts are visible too. */
function attachTokenSaveLifecycle(_req: Request, res: Response, next: NextFunction): void {
  const startedAt = Date.now();
  let responseFinished = false;
  const log: TokenSaveLog = (phase, extra = {}) => {
    logWhatsAppTokenSaveDiagnostic({ phase, durationMs: Date.now() - startedAt, ...extra });
  };
  (res.locals as any).waTokenSave = { log };
  log('received', { result: 'ok' });
  res.once('finish', () => {
    responseFinished = true;
    log('responded', {
      status: res.statusCode,
      result: res.statusCode < 400 ? 'ok' : 'error',
    });
  });
  res.once('close', () => {
    if (!responseFinished && !res.writableEnded) {
      log('aborted', { result: 'aborted', errorCategory: 'aborted' });
    }
  });
  next();
}

whatsappRouter.post('/numbers/:id/token', attachTokenSaveLifecycle, requireAdmin, async (req, res) => {
  const diag = (res.locals as any).waTokenSave as { log: TokenSaveLog };
  const session = (req as any).session || {};
  if (!session.isAdmin) {
    diag.log('authorized', { result: 'error', status: 403, errorCategory: 'auth' });
    return res.status(403).json({ error: 'Only the owner can manage WhatsApp number tokens' });
  }
  diag.log('authorized', { result: 'ok' });

  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    diag.log('failed', { result: 'error', status: 400, errorCategory: 'validation' });
    return res.status(400).json({ error: 'Invalid id' });
  }

  const startedDb = Date.now();
  let number: Awaited<ReturnType<typeof employeeWhatsAppNumbers.get>> = null;
  const lookupStarted = Date.now();
  try {
    number = await employeeWhatsAppNumbers.get(id);
  } catch (error) {
    diag.log('failed', {
      phaseDurationMs: Date.now() - lookupStarted,
      result: 'error',
      errorCategory: classifyWhatsAppError(error),
    });
    return res.status(500).json({ error: 'Could not look up WhatsApp number', code: 'whatsapp_number_lookup_failed' });
  }
  if (!number) {
    diag.log('failed', {
      phaseDurationMs: Date.now() - lookupStarted,
      result: 'error',
      status: 404,
      errorCategory: 'not_found',
    });
    return res.status(404).json({ error: 'WhatsApp number not found' });
  }
  diag.log('number_loaded', { phaseDurationMs: Date.now() - lookupStarted, result: 'ok' });

  const body = (req.body ?? {}) as Record<string, unknown>;
  const accessToken = typeof body.accessToken === 'string' ? body.accessToken.trim() : '';
  if (!accessToken) {
    diag.log('failed', { result: 'error', status: 400, errorCategory: 'validation' });
    return res.status(400).json({ error: 'accessToken is required' });
  }

  try {
    await employeeWhatsAppNumbers.storeMetaAccessToken(id, accessToken, (phase, phaseDurationMs) => {
      diag.log(phase, { phaseDurationMs, result: 'ok' });
    });
  } catch (error) {
    const code = String((error as any)?.code || '');
    diag.log('failed', { result: 'error', errorCategory: classifyWhatsAppError(error) });
    if (code === 'WHATSAPP_NUMBER_NOT_FOUND') {
      return res.status(404).json({ error: 'WhatsApp number not found' });
    }
    return res.status(500).json({ error: 'Could not save access token', code: 'whatsapp_token_db_error' });
  }

  (res.locals as any).waDiag?.addDbMs(Date.now() - startedDb);
  // Best-effort audit log; never delay the critical save response on logging.
  void activity.log({
    subjectType: 'whatsapp_number',
    subjectId: id,
    actor: 'owner',
    action: 'whatsapp_number_token_stored',
    detail: { phoneNumberId: number.phoneNumberId, tokenStored: true },
  }).catch((logError) => console.error('[WhatsApp] number token audit log failed:', whatsapp.redactWhatsappSecrets(logError)));
  return res.json({
    ok: true,
    number: { ...publicWhatsAppNumber(number), hasToken: true, registrationState: numberRegistrationState({ ...number, metaAccessTokenStored: true }) },
  });
});

whatsappRouter.post('/numbers/:id/connect', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return res.status(403).json({ error: 'Only the owner can connect a WhatsApp number' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const number = await employeeWhatsAppNumbers.get(id);
  if (!number) return res.status(404).json({ error: 'WhatsApp number not found' });
  // Connect is the transition from 'registered' to 'ready'; a number must
  // first be verified with Meta and registered for the Cloud API.
  if (numberRegistrationState(number) !== 'registered') return res.status(409).json({ error: 'Register the number for the Cloud API before connecting it' });
  // Optional owner-supplied per-number token (manual setup). Never logged/returned.
  const body = (req.body ?? {}) as Record<string, unknown>;
  const accessToken = typeof body.accessToken === 'string' ? body.accessToken.trim() : '';
  if (accessToken) {
    await employeeWhatsAppNumbers.storeMetaAccessToken(id, accessToken);
  }
  const updated = await employeeWhatsAppNumbers.markConnected(id);
  await activity.log({ subjectType: 'whatsapp_number', subjectId: id, actor: 'owner', action: 'whatsapp_number_connected', detail: { phoneNumberId: number.phoneNumberId, tokenStored: Boolean(accessToken) } }).catch((logError) => console.error('[WhatsApp] number connect audit log failed:', whatsapp.redactWhatsappSecrets(logError)));
  const stateNumber = updated ? { ...publicWhatsAppNumber(updated), registrationState: numberRegistrationState(updated) } : updated;
  return res.json({ ok: true, number: stateNumber });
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
    return res.json({ number: publicWhatsAppNumber(updated) });
  }
  const status = String(body.connectionStatus || body.status || '').trim().toLowerCase();
  if (status === 'disconnected') {
    await employeeWhatsAppNumbers.markDisconnected(id);
    return res.json({ number: publicWhatsAppNumber(await employeeWhatsAppNumbers.get(id)) });
  }
  return res.status(400).json({ error: "Only 'disconnected' or a WABA ID update is allowed. To make a number usable for Cloud API sends: verify it with Meta, register it for the Cloud API and connect it." });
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
    res.json({ number: publicWhatsAppNumber(updated), wabaId });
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
  res.json({ number: publicWhatsAppNumber(updated), wabaId });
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
  const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 100;
  const offset = typeof req.query.offset === 'string' ? Number(req.query.offset) : 0;
  const labelId = typeof req.query.labelId === 'string' ? Number(req.query.labelId) : undefined;
  const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 300) : 100;
  const safeOffset = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
  const principal = principalFor(req);
  if (!canReadInbox(principal)) return res.status(403).json({ error: 'This role has no access to the WhatsApp inbox' });
  // Sales see only customers explicitly attributed to them as original source.
  // Support sees the central inbox redacted; the owner sees everything.
  const sourceSellerId = principal?.type === 'employee' && principal.role === 'sales' ? principal.employeeId : undefined;
  const conversations = await whatsappConversations.listAll(safeLimit, safeOffset, sourceSellerId);
  const labelMap = await whatsappLabels.listForConversations(conversations.map((c) => c.id));
  let enriched = conversations.map((c) => ({ ...c, labels: labelMap.get(c.id) || [] }));
  if (Number.isSafeInteger(labelId) && (labelId as number) > 0) {
    enriched = enriched.filter((c) => (c.labels || []).some((l: any) => Number(l.id) === Number(labelId)));
  }
  return res.json({ conversations: redactConversationListForPrincipal(enriched, principal) });
});

whatsappRouter.get('/labels', requireAdmin, async (_req, res) => {
  const labels = await whatsappLabels.list();
  res.json({ labels });
});

whatsappRouter.post('/labels', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!canWriteWhatsApp(session)) return res.status(403).json({ error: 'Forbidden' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  try {
    const label = await whatsappLabels.create({
      name: String(body.name || ''),
      color: typeof body.color === 'string' ? body.color : null,
      createdByEmployeeId: session.employeeId ?? null,
    });
    await activity.log({ subjectType: 'whatsapp_label', subjectId: label.id, actor: actorLabel(session), action: 'whatsapp_label_created', detail: { name: label.name } }).catch(() => {});
    res.status(201).json({ label });
  } catch (err) {
    const message = (err as Error).message;
    const status = /already exists/i.test(message) ? 409 : 400;
    res.status(status).json({ error: message });
  }
});

whatsappRouter.patch('/labels/:id', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!canWriteWhatsApp(session)) return res.status(403).json({ error: 'Forbidden' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  try {
    const label = await whatsappLabels.update(id, {
      name: typeof body.name === 'string' ? body.name : undefined,
      color: typeof body.color === 'string' ? body.color : body.color === null ? null : undefined,
    });
    if (!label) return res.status(404).json({ error: 'Label not found' });
    await activity.log({ subjectType: 'whatsapp_label', subjectId: id, actor: actorLabel(session), action: 'whatsapp_label_updated', detail: { name: label.name } }).catch(() => {});
    res.json({ label });
  } catch (err) {
    const message = (err as Error).message;
    const status = /already exists/i.test(message) ? 409 : 400;
    res.status(status).json({ error: message });
  }
});

whatsappRouter.delete('/labels/:id', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!canWriteWhatsApp(session)) return res.status(403).json({ error: 'Forbidden' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const existing = await whatsappLabels.get(id);
  if (!existing) return res.status(404).json({ error: 'Label not found' });
  await whatsappLabels.delete(id);
  await activity.log({ subjectType: 'whatsapp_label', subjectId: id, actor: actorLabel(session), action: 'whatsapp_label_deleted', detail: { name: existing.name } }).catch(() => {});
  res.json({ ok: true });
});

whatsappRouter.post('/conversations/:id/labels', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!canWriteWhatsApp(session)) return res.status(403).json({ error: 'Forbidden' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  const decision = canViewConversation(principalFor(req), conversation, { hideExistence: true, legacyFallback: false });
  if (!decision.allowed) return denyFor(decision, res);
  if (!canManageConversation(principalFor(req), conversation)) return res.status(404).json({ error: 'Conversation not found' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const labelId = Number(body.labelId);
  if (!Number.isSafeInteger(labelId) || labelId <= 0) return res.status(400).json({ error: 'labelId is required' });
  try {
    const label = await whatsappLabels.assign(id, labelId, session.employeeId ?? null);
    await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'label', conversationId: id });
    res.status(201).json({ label, labels: await whatsappLabels.listForConversation(id) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

whatsappRouter.delete('/conversations/:id/labels/:labelId', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!canWriteWhatsApp(session)) return res.status(403).json({ error: 'Forbidden' });
  const id = Number(req.params.id);
  const labelId = Number(req.params.labelId);
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(labelId) || labelId <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (!canManageConversation(principalFor(req), conversation)) return res.status(404).json({ error: 'Conversation not found' });
  await whatsappLabels.unassign(id, labelId);
  await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'label', conversationId: id });
  res.json({ ok: true, labels: await whatsappLabels.listForConversation(id) });
});

whatsappRouter.post('/conversations/:id/read', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const existing = await whatsappConversations.get(id);
  if (!existing) return res.status(404).json({ error: 'Conversation not found' });
  if (!canManageConversation(principalFor(req), existing)) return res.status(404).json({ error: 'Conversation not found' });
  const conversation = await whatsappConversations.markRead(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'read', conversationId: id });
  res.json({ conversation: redactConversationForPrincipal(conversation as unknown as Record<string, unknown>, principalFor(req)) });
});

whatsappRouter.get('/conversations/:id', requireAdmin, async (req, res) => {
  const principal = principalFor(req);
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  const decision = canViewConversation(principal, conversation, { hideExistence: true, legacyFallback: false });
  if (!decision.allowed) return denyFor(decision, res);
  const notes = await whatsappConversationNotes.list(id);
  const activityEvents = await activity.list({ subjectType: 'whatsapp_conversation', subjectId: id, limit: 100 });
  const customer = conversation.customerId ? await customers.get(conversation.customerId) : null;
  const labels = await whatsappLabels.listForConversation(id);
  res.json({
    conversation: redactConversationForPrincipal({ ...conversation, labels }, principal),
    notes,
    activity: activityEvents,
    customer: customer ? redactConversationForPrincipal(customer as unknown as Record<string, unknown>, principal) : null,
    labels,
  });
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
  await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'transfer', conversationId: id });
  res.json({ conversation });
});

whatsappRouter.post('/conversations/:id/notes', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (!canManageConversation(principalFor(req), conversation)) return res.status(404).json({ error: 'Conversation not found' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const note = String(body.body || '').trim();
  if (!note) return res.status(400).json({ error: 'Note body is required' });
  const authorLabel = session.isAdmin ? 'Owner' : `Employee ${session.employeeId}`;
  const created = await whatsappConversationNotes.add({ conversationId: id, authorEmployeeId: session.employeeId ?? null, authorLabel, body: note });
  await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'note', conversationId: id });
  res.status(201).json({ note: created });
});
// Conversation thread messages.
whatsappRouter.get('/conversations/:id/messages', requireAdmin, async (req, res) => {
  const principal = principalFor(req);
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  const decision = canViewConversation(principal, conversation, { hideExistence: true, legacyFallback: false });
  if (!decision.allowed) return denyFor(decision, res);
  // The thread is the conversation, not a phone/number pair. Legacy rows saved
  // before `conversation_id` existed are included only for authorized readers.
  const messages = await whatsappInbox.listForConversation(conversation.id, conversation.customerPhone, 300);
  res.json({
    conversation: redactConversationForPrincipal(conversation as unknown as Record<string, unknown>, principal),
    messages: redactMessagesForPrincipal(messages.reverse() as unknown as Record<string, unknown>[], principal),
  });
});

async function sendManualWhatsAppReply(req: Request, res: any, input: {
  conversation: NonNullable<Awaited<ReturnType<typeof whatsappConversations.get>>>;
  session: any;
  messageType: 'text' | 'template' | 'image' | 'document' | 'audio';
  body: string;
  payload: Record<string, unknown>;
  senderPhoneNumberId: string;
  accessToken: string;
  outbound: { kind: 'text' | 'template' | 'media'; sourceKind: 'manual_text' | 'manual_template' | 'manual_media'; payload: Record<string, unknown> };
  replyToWamid?: string | null;
  replyToMessageId?: number | null;
  replyToPreview?: string | null;
  media?: {
    mediaId?: string | null;
    mediaMimeType?: string | null;
    mediaFilename?: string | null;
    mediaSize?: number | null;
    mediaStoragePath?: string | null;
    mediaSha256?: string | null;
    mediaStatus?: string | null;
  } | null;
}) {
  const { conversation, session, messageType, body, payload } = input;
  const idempotencyKey = String(req.header('Idempotency-Key') || '').trim();
  if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) return res.status(400).json({ error: 'A valid Idempotency-Key header is required' });
  const storedPayload = { messageType, body, ...payload };
  const created = await whatsappManualSends.createOrGet({
    idempotencyKey, conversationId: conversation.id, employeeId: session.employeeId ?? null,
    phoneNumberId: conversation.phoneNumberId!, recipientPhone: conversation.customerPhone,
    messageType, payload: storedPayload,
  });
  let event = created.event;
  let isDefiniteFailureRetry = false;
  if (!created.inserted) {
    if (event.conversationId !== conversation.id || event.phoneNumberId !== conversation.phoneNumberId || event.recipientPhone !== conversation.customerPhone || event.payload !== JSON.stringify(storedPayload)) {
      return res.status(409).json({ error: 'Idempotency-Key was already used for a different message' });
    }
    if (event.status === 'SENT') return res.status(200).json({ ok: true, duplicate: true, status: 'SENT', wamid: event.wamid });
    if (event.status === 'FAILED') {
      if (!await whatsappManualSends.retryDefiniteFailure(event.id, idempotencyKey)) return res.status(409).json({ error: 'Message is already being retried', code: 'send_in_progress' });
      isDefiniteFailureRetry = true;
    } else {
      return res.status(409).json({ error: 'Message outcome is not confirmed. Review the conversation before sending again.', code: 'send_outcome_unknown', status: event.status });
    }
  }

  let outboundResult: Awaited<ReturnType<typeof sendOutbound>>;
  try {
    const baseOutboundKey = `manual-send:${event.id}:${idempotencyKey}`;
    // If a previous outbound intent for this same manual-send key failed definitively
    // (pre-handoff) and the manual-send record was explicitly moved to retry, use a
    // deterministic new intent key so we never reuse/overwrite the failed intent.
    let outboundIdempotencyKey = baseOutboundKey;
    const priorOutbound = await whatsappOutboundIntents.getByIdempotencyKey(baseOutboundKey);
    if (isDefiniteFailureRetry && priorOutbound && priorOutbound.status === 'FAILED') {
      // Only allow when this is a real manual-send retry (record was FAILED then claimed for retry).
      outboundIdempotencyKey = `${baseOutboundKey}:retry-of:${priorOutbound.id}`;
    }
    outboundResult = await sendOutbound({
      idempotencyKey: outboundIdempotencyKey,
      sourceKind: input.outbound.sourceKind,
      sourceRef: String(event.id),
      conversationId: conversation.id,
      phoneNumberId: input.senderPhoneNumberId,
      employeeId: session.employeeId ?? conversation.employeeId ?? null,
      toPhone: conversation.customerPhone,
      kind: input.outbound.kind,
      payload: input.outbound.payload,
      accessToken: input.accessToken,
    });
  } catch (err) {
    const message = whatsapp.redactWhatsappSecrets(err);
    if ((err as any)?.preHandoff || err instanceof whatsapp.WhatsAppApiError || message === 'WhatsApp not configured') {
      await whatsappManualSends.markFailed(event.id, idempotencyKey, message);
      if (message === 'WhatsApp not configured') return res.status(503).json({ error: 'WhatsApp is not configured on the server. Add the Meta access token and phone number ID, then redeploy.', definiteFailure: true, code: 'whatsapp_not_configured' });
      return res.status(502).json({ error: message, definiteFailure: true, code: 'meta_rejected', metaStatus: (err as any)?.status, retryable: (err as any)?.retryable });
    }
    await whatsappManualSends.markAmbiguous(event.id, idempotencyKey, message).catch(() => {});
    return res.status(202).json({ ok: false, ambiguous: true, error: message, code: 'send_outcome_unknown' });
  }
  if (outboundResult.ambiguous || !outboundResult.sent) {
    await whatsappManualSends.markAmbiguous(event.id, idempotencyKey, outboundResult.intent.lastErrorCode || 'WhatsApp send outcome is ambiguous').catch(() => {});
    return res.status(202).json({ ok: false, ambiguous: true, code: 'send_outcome_unknown' });
  }
  const wamid = String(outboundResult.intent.providerMessageId || '');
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
    // Pin the message to the conversation the user is viewing. A number repair
    // must never fork a duplicate conversation for the same customer.
    recorded = await whatsappInbox.record({
      wamid,
      phone: conversation.customerPhone,
      direction: 'outbound',
      messageType,
      body,
      status: 'sent',
      phoneNumberId: conversation.phoneNumberId,
      employeeId: session.employeeId ?? conversation.employeeId,
      conversationId: conversation.id,
      replyToWamid: input.replyToWamid ?? null,
      replyToMessageId: input.replyToMessageId ?? null,
      replyToPreview: input.replyToPreview ?? null,
      mediaId: input.media?.mediaId ?? null,
      mediaMimeType: input.media?.mediaMimeType ?? null,
      mediaFilename: input.media?.mediaFilename ?? null,
      mediaSize: input.media?.mediaSize ?? null,
      mediaStoragePath: input.media?.mediaStoragePath ?? null,
      mediaSha256: input.media?.mediaSha256 ?? null,
      mediaStatus: input.media?.mediaStatus ?? null,
    });
  } catch (err) {
    historySaved = false;
    console.error('[WhatsApp] Meta accepted a manual reply but inbox persistence failed:', (err as Error).message);
  }
  await whatsappConversations.setHandlingMode(conversation.id, 'human', session.isAdmin ? 'admin' : `employee:${session.employeeId}`).catch((err) => console.error('[WhatsApp] could not set human handling mode:', (err as Error).message));
  await activity.log({ subjectType: 'whatsapp_conversation', subjectId: conversation.id, actor: session.isAdmin ? 'owner' : `employee:${session.employeeId}`, action: messageType === 'template' ? 'manual_whatsapp_template_sent' : 'manual_whatsapp_reply_sent', detail: { phoneNumberId: conversation.phoneNumberId, wamid, historySaved } }).catch((err) => console.error('[WhatsApp] could not log manual send activity:', (err as Error).message));
  // Wake every other tab/employee immediately, including the sender's own tab.
  await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'manual-send', conversationId: conversation.id });
  return res.status(201).json({ ok: true, message: recorded, sent: outboundResult.providerResponse ?? { messages: [{ id: wamid }] }, wamid, historySaved, idempotencyKey });
}

whatsappRouter.get('/media/:messageId', requireAdmin, async (req, res) => {
  const principal = principalFor(req);
  const messageId = Number(req.params.messageId);
  if (!Number.isSafeInteger(messageId) || messageId <= 0) return res.status(400).json({ error: 'Invalid message id' });
  const message = await whatsappInbox.getById(messageId);
  if (!message) return res.status(404).json({ error: 'Message not found' });
  // Media lives in the same authorization boundary as its conversation. Legacy
  // messages with no conversation id are central-inbox only (owner/support).
  if (message.conversationId != null) {
    const conversation = await whatsappConversations.get(Number(message.conversationId));
    const decision = canViewConversation(principal, conversation ?? { originalSourceSellerEmployeeId: null }, { hideExistence: true, legacyFallback: false });
    if (!decision.allowed || !conversation) return res.status(404).json({ error: 'Message not found' });
  } else if (!canAccessCentralInbox(principal)) {
    return res.status(404).json({ error: 'Message not found' });
  }
  if (!message.mediaStoragePath || message.mediaStatus !== 'downloaded') {
    return res.status(404).json({ error: 'Media is not available for this message' });
  }
  try {
    const stored = await readStoredMedia(message.mediaStoragePath);
    const mime = message.mediaMimeType || 'application/octet-stream';
    const filename = (message.mediaFilename || `whatsapp-media-${message.id}`).replace(/[^a-zA-Z0-9._-]+/g, '_');
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Length', String(stored.buffer.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const inline = mime.startsWith('image/') || mime.startsWith('audio/');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${filename}"`);
    return res.status(200).send(stored.buffer);
  } catch {
    return res.status(404).json({ error: 'Media file could not be read' });
  }
});

whatsappRouter.post('/conversations/:id/media', requireAdmin, waUpload.single('file'), async (req, res) => {
  const session = (req as any).session || {};
  if (!canWriteWhatsApp(session)) return res.status(403).json({ error: 'Forbidden' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (!canManageConversation(principalFor(req), conversation)) return res.status(404).json({ error: 'Conversation not found' });
  const resolved = await resolveWhatsAppSender(conversation);
  if (!resolved.ok) return res.status(resolved.status).json({ error: resolved.error, code: resolved.code, ...resolved.details });
  const senderPhoneNumberId = resolved.number.phoneNumberId;

  const file = (req as any).file as { originalname?: string; mimetype?: string; size?: number; buffer?: Buffer } | undefined;
  if (!file || !file.buffer) return res.status(400).json({ error: 'A media file is required' });
  const caption = String((req.body as any)?.caption || '').trim();
  const reply = await resolveReplyTarget(conversation.id, (req.body as any)?.replyToMessageId);
  if (!reply.ok) return res.status(reply.status).json({ error: reply.error });

  const kind = detectMediaKind(String(file.mimetype || ''), file.originalname || null);
  if (!kind || (kind !== 'image' && kind !== 'document' && kind !== 'audio')) {
    return res.status(400).json({ error: 'Only image, document, and audio/voice files are supported' });
  }
  const validation = validateOutboundMedia({ kind, mimeType: String(file.mimetype || ''), size: Number(file.size || file.buffer.length || 0), filename: file.originalname || null });
  if (!validation.ok) return res.status(400).json({ error: validation.error });

  if (!await isWhatsAppServiceWindowOpen(conversation)) {
    return res.status(409).json({ error: 'The 24-hour WhatsApp service window is closed. Send an approved template instead.', code: 'whatsapp_template_required' });
  }

  const filename = (file.originalname || `upload.${kind}`).slice(0, 160);
  const body = caption || (kind === 'image' ? '[Image]' : kind === 'audio' ? '[Audio]' : `[Document: ${filename}]`);
  const messageType = kind;

  const idempotencyKey = String(req.header('Idempotency-Key') || '').trim();
  if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) return res.status(400).json({ error: 'A valid Idempotency-Key header is required' });
  const storedPayload = { messageType, body, caption, filename, mimeType: validation.mime, size: validation.size, replyToMessageId: reply.value?.replyToMessageId ?? null, replyToWamid: reply.value?.replyToWamid ?? null };
  const created = await whatsappManualSends.createOrGet({
    idempotencyKey, conversationId: conversation.id, employeeId: session.employeeId ?? null,
    phoneNumberId: senderPhoneNumberId, recipientPhone: conversation.customerPhone,
    messageType, payload: storedPayload,
  });
  let event = created.event;
  let isDefiniteFailureRetry = false;
  if (!created.inserted) {
    if (event.conversationId !== conversation.id || event.phoneNumberId !== senderPhoneNumberId || event.recipientPhone !== conversation.customerPhone || event.payload !== JSON.stringify(storedPayload)) {
      return res.status(409).json({ error: 'Idempotency-Key was already used for a different message' });
    }
    if (event.status === 'SENT') return res.status(200).json({ ok: true, duplicate: true, status: 'SENT', wamid: event.wamid });
    if (event.status === 'FAILED') {
      if (!await whatsappManualSends.retryDefiniteFailure(event.id, idempotencyKey)) return res.status(409).json({ error: 'Message is already being retried', code: 'send_in_progress' });
      isDefiniteFailureRetry = true;
    } else {
      return res.status(409).json({ error: 'Message outcome is not confirmed. Review the conversation before sending again.', code: 'send_outcome_unknown', status: event.status });
    }
  }

  let uploadId: string;
  let outboundResult: Awaited<ReturnType<typeof sendOutbound>>;
  try {
    const upload = await whatsapp.uploadMedia({ phoneNumberId: senderPhoneNumberId, buffer: file.buffer as Buffer, mimeType: validation.mime, filename, accessToken: resolved.token });
    uploadId = upload.id;
    const baseOutboundKey = `manual-media:${event.id}:${idempotencyKey}`;
    let outboundIdempotencyKey = baseOutboundKey;
    const priorOutbound = await whatsappOutboundIntents.getByIdempotencyKey(baseOutboundKey);
    if (isDefiniteFailureRetry && priorOutbound && priorOutbound.status === 'FAILED') {
      outboundIdempotencyKey = `${baseOutboundKey}:retry-of:${priorOutbound.id}`;
    }
    outboundResult = await sendOutbound({
      idempotencyKey: outboundIdempotencyKey,
      sourceKind: 'manual_media',
      sourceRef: String(event.id),
      conversationId: conversation.id,
      phoneNumberId: senderPhoneNumberId,
      employeeId: session.employeeId ?? conversation.employeeId ?? null,
      toPhone: conversation.customerPhone,
      kind: 'media',
      payload: {
        type: kind,
        ...(kind === 'image' ? { image: { id: uploadId, ...(caption ? { caption: String(caption) } : {}) } }
          : kind === 'audio' ? { audio: { id: uploadId } }
          : { document: { id: uploadId, ...(caption ? { caption: String(caption) } : {}), ...(filename ? { filename: String(filename) } : {}) } }),
        ...(reply.value?.replyToWamid ? { context: { message_id: String(reply.value.replyToWamid) } } : {}),
      },
      accessToken: resolved.token,
    });
  } catch (err) {
    const message = whatsapp.redactWhatsappSecrets(err);
    if (err instanceof whatsapp.WhatsAppApiError) {
      await whatsappManualSends.markFailed(event.id, idempotencyKey, message);
      return res.status(502).json({ error: message, definiteFailure: true, code: 'meta_rejected', metaStatus: err.status, retryable: err.retryable });
    }
    if (message === 'WhatsApp not configured') {
      await whatsappManualSends.markFailed(event.id, idempotencyKey, message);
      return res.status(503).json({ error: 'WhatsApp is not configured on the server. Add the Meta access token and phone number ID, then redeploy.', definiteFailure: true, code: 'whatsapp_not_configured' });
    }
    // Definite pre-handoff failures throw from outbound service; uncertain ones return ambiguous.
    if ((err as any)?.preHandoff) {
      await whatsappManualSends.markFailed(event.id, idempotencyKey, message);
      return res.status(502).json({ error: message, definiteFailure: true, code: 'meta_rejected' });
    }
    await whatsappManualSends.markAmbiguous(event.id, idempotencyKey, message).catch(() => {});
    return res.status(202).json({ ok: false, ambiguous: true, error: message, code: 'send_outcome_unknown' });
  }

  if (outboundResult.ambiguous || !outboundResult.sent) {
    await whatsappManualSends.markAmbiguous(event.id, idempotencyKey, outboundResult.intent.lastErrorCode || 'WhatsApp send outcome is ambiguous').catch(() => {});
    return res.status(202).json({ ok: false, ambiguous: true, code: 'send_outcome_unknown' });
  }

  const wamid = String(outboundResult.intent.providerMessageId || '');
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

  let mediaStoragePath: string | null = null;
  let mediaSha256: string | null = null;
  try {
    const stored = await storeMediaBuffer({ conversationId: conversation.id, messageKey: `out-${wamid || Date.now()}`, buffer: file.buffer as Buffer, mimeType: validation.mime, filename });
    mediaStoragePath = stored.storagePath;
    mediaSha256 = stored.sha256;
  } catch (err) {
    console.error('[WhatsApp] failed to store outbound media locally:', (err as Error).message);
  }

  let recorded: unknown = null;
  let historySaved = true;
  try {
    recorded = await whatsappInbox.record({
      wamid, phone: conversation.customerPhone, direction: 'outbound', messageType, body, status: 'sent',
      phoneNumberId: senderPhoneNumberId, employeeId: session.employeeId ?? conversation.employeeId, conversationId: conversation.id,
      replyToWamid: reply.value?.replyToWamid ?? null, replyToMessageId: reply.value?.replyToMessageId ?? null, replyToPreview: reply.value?.replyToPreview ?? null,
      mediaId: (typeof uploadId !== 'undefined' ? uploadId : null), mediaMimeType: validation.mime, mediaFilename: filename, mediaSize: validation.size,
      mediaStoragePath, mediaSha256, mediaStatus: mediaStoragePath ? 'downloaded' : 'failed',
    });
  } catch (err) {
    historySaved = false;
    console.error('[WhatsApp] Meta accepted a manual media send but inbox persistence failed:', (err as Error).message);
  }

  await whatsappConversations.setHandlingMode(conversation.id, 'human', actorLabel(session)).catch((err) => console.error('[WhatsApp] could not set human handling mode:', (err as Error).message));
  await activity.log({ subjectType: 'whatsapp_conversation', subjectId: conversation.id, actor: session.isAdmin ? 'owner' : `employee:${session.employeeId}`, action: 'manual_whatsapp_media_sent', detail: { phoneNumberId: senderPhoneNumberId, wamid, historySaved, kind, filename } }).catch(() => {});
  await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'manual-send', conversationId: conversation.id });
  return res.status(201).json({ ok: true, message: recorded, sent: outboundResult.providerResponse ?? { messages: [{ id: wamid }] }, wamid, historySaved, idempotencyKey });
});

// Manual reply through the conversation's exact receiving WhatsApp number.
// Only the owner or the customer's original source seller may reply.
whatsappRouter.post('/conversations/:id/reply', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!canWriteWhatsApp(session)) return res.status(403).json({ error: 'Forbidden' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (!canManageConversation(principalFor(req), conversation)) return res.status(404).json({ error: 'Conversation not found' });
  const resolved = await resolveWhatsAppSender(conversation);
  if (!resolved.ok) return res.status(resolved.status).json({ error: resolved.error, code: resolved.code, ...resolved.details });
  const senderPhoneNumberId = resolved.number.phoneNumberId;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const text = String(body.body || '').trim();
  if (!text) return res.status(400).json({ error: 'Message body is required' });
  const replyTarget = await resolveReplyTarget(conversation.id, body.replyToMessageId);
  if (!replyTarget.ok) return res.status(replyTarget.status).json({ error: replyTarget.error });
  if (!await isWhatsAppServiceWindowOpen(conversation)) {
    return res.status(409).json({ error: 'The 24-hour WhatsApp service window is closed. Send an approved template instead.', code: 'whatsapp_template_required' });
  }
  return sendManualWhatsAppReply(req, res, {
    conversation, session, messageType: 'text', body: text,
    payload: { body: text, replyToMessageId: replyTarget.value?.replyToMessageId ?? null, replyToWamid: replyTarget.value?.replyToWamid ?? null },
    senderPhoneNumberId,
    accessToken: resolved.token,
    replyToWamid: replyTarget.value?.replyToWamid ?? null,
    replyToMessageId: replyTarget.value?.replyToMessageId ?? null,
    replyToPreview: replyTarget.value?.replyToPreview ?? null,
    outbound: {
      kind: 'text',
      sourceKind: 'manual_text',
      payload: { type: 'text', text: { body: text, preview_url: false }, ...(replyTarget.value?.replyToWamid ? { context: { message_id: String(replyTarget.value.replyToWamid) } } : {}) },
    },
  });
});

// Approved template reply is available even when the 24-hour service window is closed.
whatsappRouter.post('/conversations/:id/template', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  if (!canWriteWhatsApp(session)) return res.status(403).json({ error: 'Forbidden' });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (!canManageConversation(principalFor(req), conversation)) return res.status(404).json({ error: 'Conversation not found' });
  const resolved = await resolveWhatsAppSender(conversation);
  if (!resolved.ok) return res.status(resolved.status).json({ error: resolved.error, code: resolved.code, ...resolved.details });
  const senderPhoneNumberId = resolved.number.phoneNumberId;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const name = String(body.name || '').trim();
  const language = String(body.language || 'en').trim() || 'en';
  const parameters = Array.isArray(body.parameters) ? body.parameters.map((value) => String(value ?? '')) : [];
  if (!name) return res.status(400).json({ error: 'Template name is required' });
  const replyTarget = await resolveReplyTarget(conversation.id, body.replyToMessageId);
  if (!replyTarget.ok) return res.status(replyTarget.status).json({ error: replyTarget.error });
  const template = await sql.get<{ name: string; language: string; status: string; parameter_count: number }>(
    'SELECT name, language, status, parameter_count FROM whatsapp_templates WHERE name=? AND language=?', [name, language],
  );
  if (!template || template.status !== 'APPROVED') return res.status(400).json({ error: 'Template is not locally marked APPROVED. Verify approval in Meta first.' });
  if (parameters.length !== Number(template.parameter_count || 0)) return res.status(400).json({ error: `Template requires exactly ${Number(template.parameter_count || 0)} body parameter(s)` });
  const summary = `Template ${name} (${language})${parameters.length ? ` — ${parameters.join(' | ')}` : ''}`;
  const components = parameters.length ? [{ type: 'body', parameters: parameters.map((p) => ({ type: 'text', text: String(p) })) }] : undefined;
  const templatePayload: Record<string, unknown> = { name, language: { code: language } };
  if (components) templatePayload.components = components;
  return sendManualWhatsAppReply(req, res, {
    conversation, session, messageType: 'template', body: summary,
    payload: { name, language, parameters, replyToMessageId: replyTarget.value?.replyToMessageId ?? null, replyToWamid: replyTarget.value?.replyToWamid ?? null },
    senderPhoneNumberId,
    accessToken: resolved.token,
    replyToWamid: replyTarget.value?.replyToWamid ?? null,
    replyToMessageId: replyTarget.value?.replyToMessageId ?? null,
    replyToPreview: replyTarget.value?.replyToPreview ?? null,
    outbound: {
      kind: 'template',
      sourceKind: 'manual_template',
      payload: { type: 'template', template: templatePayload, ...(replyTarget.value?.replyToWamid ? { context: { message_id: String(replyTarget.value.replyToWamid) } } : {}) },
    },
  });
});

// Explicit AI/human handling control.
whatsappRouter.patch('/conversations/:id/handling', requireAdmin, async (req, res) => {
  const session = (req as any).session || {};
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const conversation = await whatsappConversations.get(id);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  if (!canManageConversation(principalFor(req), conversation)) return res.status(404).json({ error: 'Conversation not found' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const mode = String(body.mode || '').trim();
  if (mode !== 'ai' && mode !== 'human') return res.status(400).json({ error: "mode must be 'ai' or 'human'" });
  const actor = session.isAdmin ? 'admin' : `employee:${session.employeeId}`;
  const updated = await whatsappConversations.setHandlingMode(id, mode, actor);
  await activity.log({ subjectType: 'whatsapp_conversation', subjectId: id, actor, action: mode === 'human' ? 'human_takeover' : 'ai_resumed', toState: mode });
  await publishWhatsAppInboxEvent({ type: 'whatsapp:update', reason: 'handling', conversationId: id });
  res.json({ conversation: updated });
});

function requireOwnerOnly(req: any, res: any): boolean {
  const session = req.session || {};
  if (session.isAdmin === true) return true;
  res.status(403).json({ error: 'Forbidden', code: 'owner_only', message: 'Only the owner can perform this action.' });
  return false;
}

async function auditOutboundReconciliation(input: { intentId: number; actorEmployeeId: number | null; actorLabel: string; action: string; fromStatus: string | null; toStatus: string | null; reason?: string | null; evidenceRef?: string | null; providerMessageId?: string | null }) {
  await sql.run(
    `INSERT INTO whatsapp_outbound_reconciliation_audit (outbound_intent_id, actor_employee_id, actor_label, action, from_status, to_status, reason, evidence_ref, provider_message_id)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [input.intentId, input.actorEmployeeId, input.actorLabel, input.action, input.fromStatus, input.toStatus, input.reason ?? null, input.evidenceRef ?? null, input.providerMessageId ?? null],
  );
  await activity.log({
    subjectType: 'whatsapp_outbound_intent',
    subjectId: input.intentId,
    actor: input.actorLabel,
    action: 'whatsapp_outbound_reconciled',
    fromState: input.fromStatus ?? undefined,
    toState: input.toStatus ?? undefined,
    detail: { reconciliationAction: input.action, reason: input.reason ?? null, evidenceRef: input.evidenceRef ?? null, providerMessageId: input.providerMessageId ?? null },
  }).catch(() => {});
}

// Owner-only outbound send reconciliation (AMBIGUOUS/FAILED review). No sales/support access.
whatsappRouter.get('/outbound-intents', requireAdmin, async (req, res) => {
  if (!requireOwnerOnly(req, res)) return;
  const status = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
  const rows = status
    ? await sql.all<any>('SELECT * FROM whatsapp_outbound_intents WHERE status=? ORDER BY updated_at DESC LIMIT 100', [status])
    : await whatsappOutboundIntents.listForReview(100);
  const items = Array.isArray(rows) ? rows : [];
  return res.json({ intents: items.map((r: any) => ({
    id: Number(r.id), idempotencyKey: r.idempotency_key, sourceKind: r.source_kind, sourceRef: r.source_ref,
    conversationId: r.conversation_id == null ? null : Number(r.conversation_id), phoneNumberId: r.phone_number_id,
    employeeId: r.employee_id == null ? null : Number(r.employee_id), toPhone: r.to_phone, messageKind: r.message_kind,
    status: r.status, providerMessageId: r.provider_message_id, attemptCount: Number(r.attempt_count || 0),
    lastErrorCode: r.last_error_code, ownerReviewStatus: r.owner_review_status, ownerReviewedBy: r.owner_reviewed_by,
    ownerReviewNote: r.owner_review_note, ownerReviewedAt: r.owner_reviewed_at, createdAt: r.created_at, updatedAt: r.updated_at, sentAt: r.sent_at,
  })) });
});

whatsappRouter.post('/outbound-intents/:id/reconcile', requireAdmin, async (req, res) => {
  if (!requireOwnerOnly(req, res)) return;
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const action = String(body.action || '').trim();
  const reason = String(body.reason || '').trim();
  const evidenceRef = String(body.evidenceRef || '').trim();
  const providerMessageId = String(body.providerMessageId || '').trim();
  const intent = await whatsappOutboundIntents.getById(id);
  if (!intent) return res.status(404).json({ error: 'Outbound intent not found' });
  const session = (req as any).session || {};
  const actorLabel = session.isAdmin ? 'owner' : `employee:${session.employeeId}`;
  const actorEmployeeId = session.employeeId ?? null;

  if (action === 'confirm_sent') {
    if (!providerMessageId && !evidenceRef) return res.status(400).json({ error: 'confirm_sent requires providerMessageId or evidenceRef' });
    if (!['AMBIGUOUS', 'SENDING'].includes(intent.status)) return res.status(409).json({ error: 'Intent is not ambiguous' });
    await whatsappOutboundIntents.markOwnerReview(id, { status: 'SENT', ownerReviewStatus: 'confirmed_sent', ownerReviewedBy: actorLabel, ownerReviewNote: reason || 'Confirmed sent by owner', providerMessageId: providerMessageId || null });
    await auditOutboundReconciliation({ intentId: id, actorEmployeeId, actorLabel, action, fromStatus: intent.status, toStatus: 'SENT', reason, evidenceRef, providerMessageId: providerMessageId || null });
    return res.json({ ok: true });
  }

  if (action === 'confirm_failed') {
    if (!reason) return res.status(400).json({ error: 'confirm_failed requires reason' });
    if (!['AMBIGUOUS', 'SENDING'].includes(intent.status)) return res.status(409).json({ error: 'Intent is not ambiguous' });
    await whatsappOutboundIntents.markOwnerReview(id, { status: 'FAILED', ownerReviewStatus: 'confirmed_failed', ownerReviewedBy: actorLabel, ownerReviewNote: reason, providerMessageId: providerMessageId || null });
    await auditOutboundReconciliation({ intentId: id, actorEmployeeId, actorLabel, action, fromStatus: intent.status, toStatus: 'FAILED', reason, evidenceRef, providerMessageId: providerMessageId || null });
    return res.json({ ok: true });
  }

  if (action === 'approve_retry') {
    // Only proven pre-handoff failures can be retried, and only by creating a NEW intent.
    if (intent.status !== 'FAILED') return res.status(409).json({ error: 'Only FAILED intents can be approved for retry' });
    if (intent.ownerReviewStatus === 'needs_review' || intent.lastErrorCode === 'STALE_OUTBOUND_SEND_NEEDS_REVIEW') return res.status(409).json({ error: 'Ambiguous/unknown handoff intents cannot be retried' });
    if (!reason) return res.status(400).json({ error: 'approve_retry requires reason' });
    await whatsappOutboundIntents.markOwnerReview(id, { status: 'FAILED', ownerReviewStatus: 'retry_approved', ownerReviewedBy: actorLabel, ownerReviewNote: reason, providerMessageId: providerMessageId || null });
    await auditOutboundReconciliation({ intentId: id, actorEmployeeId, actorLabel, action, fromStatus: intent.status, toStatus: 'FAILED', reason, evidenceRef, providerMessageId: providerMessageId || null });
    return res.json({ ok: true, note: 'Retry approved for original record. Create a new outbound intent/message with a new idempotency key; do not reuse this ambiguous/failed intent.' });
  }

  return res.status(400).json({ error: 'Unsupported action' });
});
