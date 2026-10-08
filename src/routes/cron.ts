import { Router } from 'express';
import type { Request, Response } from 'express';
import { config } from '../config';
import { runCatalogSync } from '../services/charging/scheduler';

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
  try {
    const startedAt = Date.now();
    await runCatalogSync('cron');
    return res.json({ ok: true, durationMs: Date.now() - startedAt });
  } catch (err) {
    console.error('[cron] charging sync failed:', (err as Error).message);
    return res.status(500).json({ ok: false, error: 'Charging sync failed' });
  }
});