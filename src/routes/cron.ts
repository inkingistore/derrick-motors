import { Router } from 'express';
import type { Request, Response } from 'express';
import { config } from '../config';
import { runCatalogSync } from '../services/charging/scheduler';
import { runScheduledDiscovery } from '../services/discovery/scheduler';
import { runDistributionRecovery } from '../services/vehicle-request-distribution';
import { runWhatsAppWebhookRecovery } from '../services/whatsapp-webhook-processor';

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
  const provided =
    String((req.headers.authorization || '').replace(/^Bearer\s+/i, '')) ||
    String((req.query as Record<string, unknown>).secret || '');
  return provided === secret;
}

cronRouter.get('/charging', async (req: Request, res: Response) => {
  if (!isAuthorized(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  if (!config.charging.enabled) {
    return res.json({ ok: true, skipped: true, reason: 'CHARGING_ENABLED is not set' });
  }
  try {
    const startedAt = Date.now();
    await runCatalogSync('cron');
    return res.json({ ok: true, durationMs: Date.now() - startedAt });
  } catch (err) {
    console.error('[cron] charging sync failed:', (err as Error).message);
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
    return res.json({ ok: true, skipped: true, reason: 'DISCOVERY_ENABLED is not set' });
  }
  try {
    const startedAt = Date.now();
    await runScheduledDiscovery('cron');
    return res.json({ ok: true, durationMs: Date.now() - startedAt });
  } catch (err) {
    console.error('[cron] discovery failed:', (err as Error).message);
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
  try {
    const startedAt = Date.now();
    const summary = await runDistributionRecovery('cron');
    return res.json({ ok: true, ...summary, durationMs: Date.now() - startedAt });
  } catch (err) {
    console.error('[cron] whatsapp distribution failed:', (err as Error).message);
    return res.status(500).json({ ok: false, error: 'WhatsApp distribution failed' });
  }
});

/** Durable inbound WhatsApp event recovery. */
cronRouter.get('/whatsapp-webhook-events', async (req: Request, res: Response) => {
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const startedAt = Date.now();
    const summary = await runWhatsAppWebhookRecovery(10);
    return res.json({ ok: true, ...summary, durationMs: Date.now() - startedAt });
  } catch (err) {
    console.error('[cron] WhatsApp webhook recovery failed:', (err as Error).message);
    return res.status(500).json({ ok: false, error: 'WhatsApp webhook recovery failed' });
  }
});
