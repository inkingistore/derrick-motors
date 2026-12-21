import { Router } from 'express';
import type { Request, Response } from 'express';
import { config } from '../config';
import { runCatalogSync } from '../services/charging/scheduler';
import { runScheduledDiscovery } from '../services/discovery/scheduler';
import { runDistributionRecovery } from '../services/vehicle-request-distribution';
import { runWhatsAppWebhookRecovery } from '../services/whatsapp-webhook-processor';
import { recordCronRun, getCronRuns } from '../services/cron-status';
import { whatsappInboxEvents } from '../db/whatsapp-inbox-events';
import { recoverEmployeeWhatsAppNotifications } from '../services/whatsapp-notification-delivery';
import { runFollowUpReminders } from '../services/followup-reminders';

/**
 * Cron entry point for serverless hosts.
 *
 * Vercel invokes `/api/cron/charging` on its schedule and sends Vercel's
 * `CRON_SECRET` as `Authorization: Bearer <secret>` whenever that variable is
 * set — which is exactly what this route checks. In development (no secret),
 * the route stays callable so the schedule can be exercised locally.
 */
export const cronRouter = Router();

function isAuthorized(req: Request): boolean {
  const secret = (process.env.CRON_SECRET || '').trim();
  if (!secret) return config.nodeEnv !== 'production';
  const auth = String(req.headers.authorization || '');
  const match = auth.match(/^Bearer\s+(.+)$/i);
  const provided = match ? match[1].trim() : '';
  return provided === secret;
}

cronRouter.get('/charging', async (req: Request, res: Response) => {
  if (!isAuthorized(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  if (!config.charging.enabled) {
    const record = { route: 'charging', status: 'success' as const, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), durationMs: 0, error: undefined, trigger: 'cron' };
    await recordCronRun(record).catch(() => {});
    return res.json({ ok: true, skipped: true, reason: 'CHARGING_ENABLED is not set' });
  }
  const startedAt = Date.now();
  const startedIso = new Date(startedAt).toISOString();
  try {
    await runCatalogSync('cron');
    const finishedAt = Date.now();
    await recordCronRun({ route: 'charging', status: 'success', startedAt: startedIso, finishedAt: new Date(finishedAt).toISOString(), durationMs: finishedAt - startedAt, trigger: 'cron' }).catch(() => {});
    return res.json({ ok: true, durationMs: finishedAt - startedAt });
  } catch (err) {
    console.error('[cron] charging sync failed:', (err as Error).message);
    await recordCronRun({ route: 'charging', status: 'failure', startedAt: startedIso, finishedAt: new Date().toISOString(), durationMs: Date.now() - startedAt, error: (err as Error).message, trigger: 'cron' }).catch(() => {});
    return res.status(500).json({ ok: false, error: 'Charging sync failed' });
  }
});

/**
 * Discovery pass.
 *
 * Vercel's cron timeout is short, so this runs one bounded pass and returns; the
 * work itself is capped by `maxPagesPerRun` and `maxRecordsPerRun`. Nothing here
 * publishes or prices anything — a scheduled run can only ever add drafts.
 */
cronRouter.get('/discovery', async (req: Request, res: Response) => {
  if (!isAuthorized(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  if (!config.discovery.enabled) {
    await recordCronRun({ route: 'discovery', status: 'success', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), durationMs: 0, trigger: 'cron' }).catch(() => {});
    return res.json({ ok: true, skipped: true, reason: 'DISCOVERY_ENABLED is not set' });
  }
  const startedAt = Date.now();
  const startedIso = new Date(startedAt).toISOString();
  try {
    await runScheduledDiscovery('cron');
    const finishedAt = Date.now();
    await recordCronRun({ route: 'discovery', status: 'success', startedAt: startedIso, finishedAt: new Date(finishedAt).toISOString(), durationMs: finishedAt - startedAt, trigger: 'cron' }).catch(() => {});
    return res.json({ ok: true, durationMs: finishedAt - startedAt });
  } catch (err) {
    console.error('[cron] discovery failed:', (err as Error).message);
    await recordCronRun({ route: 'discovery', status: 'failure', startedAt: startedIso, finishedAt: new Date().toISOString(), durationMs: Date.now() - startedAt, error: (err as Error).message, trigger: 'cron' }).catch(() => {});
    return res.status(500).json({ ok: false, error: 'Discovery failed' });
  }
});

/**
 * Distribution queue recovery.
 *
 * Resumes QUEUED rows left behind by a crashed or cold-stopped in-request
 * queue. It runs through the same pipeline as the send endpoint: consent,
 * 24-hour-window and template checks are re-applied, rows are claimed
 * atomically, and AMBIGUOUS rows are never resent automatically.
 */
cronRouter.get('/whatsapp-distribution', async (req: Request, res: Response) => {
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' });
  const startedAt = Date.now();
  const startedIso = new Date(startedAt).toISOString();
  try {
    const summary = await runDistributionRecovery('cron');
    const finishedAt = Date.now();
    await recordCronRun({ route: 'whatsapp-distribution', status: 'success', startedAt: startedIso, finishedAt: new Date(finishedAt).toISOString(), durationMs: finishedAt - startedAt, trigger: 'cron' }).catch(() => {});
    return res.json({ ok: true, ...summary, durationMs: finishedAt - startedAt });
  } catch (err) {
    console.error('[cron] whatsapp distribution failed:', (err as Error).message);
    await recordCronRun({ route: 'whatsapp-distribution', status: 'failure', startedAt: startedIso, finishedAt: new Date().toISOString(), durationMs: Date.now() - startedAt, error: (err as Error).message, trigger: 'cron' }).catch(() => {});
    return res.status(500).json({ ok: false, error: 'WhatsApp distribution failed' });
  }
});

/** Durable inbound WhatsApp event recovery. */
cronRouter.get('/whatsapp-webhook-events', async (req: Request, res: Response) => {
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' });
  const startedAt = Date.now();
  const startedIso = new Date(startedAt).toISOString();
  try {
    const summary = await runWhatsAppWebhookRecovery(10);
    const prunedEvents = await whatsappInboxEvents.prune(7).catch(() => 0);
    const finishedAt = Date.now();
    await recordCronRun({ route: 'whatsapp-webhook-events', status: 'success', startedAt: startedIso, finishedAt: new Date(finishedAt).toISOString(), durationMs: finishedAt - startedAt, trigger: 'cron' }).catch(() => {});
    return res.json({ ok: true, ...summary, prunedInboxEvents: prunedEvents, durationMs: finishedAt - startedAt });
  } catch (err) {
    console.error('[cron] WhatsApp webhook recovery failed:', (err as Error).message);
    await recordCronRun({ route: 'whatsapp-webhook-events', status: 'failure', startedAt: startedIso, finishedAt: new Date().toISOString(), durationMs: Date.now() - startedAt, error: (err as Error).message, trigger: 'cron' }).catch(() => {});
    return res.status(500).json({ ok: false, error: 'WhatsApp webhook recovery failed' });
  }
});

/**
 * Monitoring endpoint — returns the last recorded run for every known cron route.
 * Gated by the same CRON_SECRET so only the scheduler operator can read it.
 */
/** Follow-up reminder pass (in-app notifications only). Safe to call repeatedly; dedupe is enforced. */
cronRouter.get('/followup-reminders', async (req: Request, res: Response) => {
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' });
  const startedAt = Date.now();
  const startedIso = new Date(startedAt).toISOString();
  try {
    const summary = await runFollowUpReminders();
    const finishedAt = Date.now();
    await recordCronRun({ route: 'followup-reminders', status: 'success', startedAt: startedIso, finishedAt: new Date(finishedAt).toISOString(), durationMs: finishedAt - startedAt, trigger: 'cron' }).catch(() => {});
    return res.json({ ok: true, ...summary, durationMs: finishedAt - startedAt });
  } catch (err) {
    console.error('[cron] follow-up reminders failed:', (err as Error).message);
    await recordCronRun({ route: 'followup-reminders', status: 'failure', startedAt: startedIso, finishedAt: new Date().toISOString(), durationMs: Date.now() - startedAt, error: (err as Error).message, trigger: 'cron' }).catch(() => {});
    return res.status(500).json({ ok: false, error: 'Follow-up reminders failed' });
  }
});

/** Dedicated, frequent recovery pass for employee WhatsApp notifications. */
cronRouter.get('/employee-notifications', async (req: Request, res: Response) => {
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' });
  const startedAt = Date.now();
  const startedIso = new Date(startedAt).toISOString();
  try {
    const summary = await recoverEmployeeWhatsAppNotifications(25);
    const finishedAt = Date.now();
    await recordCronRun({ route: 'employee-notifications', status: 'success', startedAt: startedIso, finishedAt: new Date(finishedAt).toISOString(), durationMs: finishedAt - startedAt, trigger: 'cron' }).catch(() => {});
    return res.json({ ok: true, employeeNotificationWhatsApp: summary, durationMs: finishedAt - startedAt });
  } catch (err) {
    console.error('[cron] employee notification recovery failed:', (err as Error).message);
    await recordCronRun({ route: 'employee-notifications', status: 'failure', startedAt: startedIso, finishedAt: new Date().toISOString(), durationMs: Date.now() - startedAt, error: (err as Error).message, trigger: 'cron' }).catch(() => {});
    return res.status(500).json({ ok: false, error: 'Employee notification recovery failed' });
  }
});

cronRouter.get('/status', async (req: Request, res: Response) => {
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const runs = await getCronRuns();
    return res.json({ ok: true, routes: runs });
  } catch (err) {
    console.error('[cron] status read failed:', (err as Error).message);
    return res.status(500).json({ ok: false, error: 'Cron status unavailable' });
  }
});
