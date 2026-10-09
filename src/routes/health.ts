import { Router } from 'express';
import { sql } from '../db/connection';
import { storageConfigured } from '../lib/storage';

export const healthRouter = Router();

healthRouter.get('/', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'DERRICK Motors - AI Car Dealership',
    timestamp: new Date().toISOString(),
    // Non-secret diagnostics: which persistence backends are active. Handy for
    // confirming a production deploy is durable instead of writing to an
    // ephemeral serverless /tmp.
    db: sql.engine,
    storage: storageConfigured() ? 'supabase' : 'local',
  });
});