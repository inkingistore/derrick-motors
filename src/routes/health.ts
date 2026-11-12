import { Router } from 'express';
import { sql } from '../db/connection';
import { isProductionRuntime, storageConfigured } from '../lib/storage';

export const healthRouter = Router();

healthRouter.get('/', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'DERRICK Motors - AI Car Dealership',
    timestamp: new Date().toISOString(),
    // Non-secret diagnostics: which persistence backends are active. Handy for
    // confirming a production deploy is durable instead of writing to an
    // ephemeral serverless /tmp. `missing` in production means uploads are
    // refused on purpose (see `storeUpload`).
    db: sql.engine,
    storage: storageConfigured() ? 'supabase' : isProductionRuntime() ? 'missing' : 'local',
    // `false` in production means there is no durable destination for uploads.
    storagePersistent: storageConfigured() || !isProductionRuntime(),
    // Non-secret deploy diagnostics: which environment and build is serving, and
    // only *whether* (never the value of) the durable-storage credentials exist.
    // Used to tell a stale build apart from variables that never reached the
    // function.
    commit: (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7) || null,
    runtime: process.env.VERCEL_ENV || (process.env.VERCEL ? 'vercel' : 'local'),
    env: {
      supabaseUrl: Boolean((process.env.SUPABASE_URL || '').trim()),
      supabaseServiceRoleKey: Boolean((process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()),
      supabaseDbUrl: Boolean((process.env.SUPABASE_DB_URL || '').trim()),
    },
  });
});