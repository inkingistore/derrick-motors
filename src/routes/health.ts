import { Router } from 'express';
import { sql } from '../db/connection';
import { isProductionRuntime, storageConfigured } from '../lib/storage';
import { checkProductionEnv } from '../lib/production-env';

export const healthRouter = Router();

healthRouter.get('/', async (_req, res) => {
  const persistentStorage = storageConfigured() || !isProductionRuntime();
  const envCheck = checkProductionEnv();
  const common = {
    service: 'DERRICK Motors - AI Car Dealership',
    timestamp: new Date().toISOString(),
    db: sql.engine,
    storage: storageConfigured() ? 'supabase' : isProductionRuntime() ? 'missing' : 'local',
    storagePersistent: persistentStorage,
    commit: (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7) || null,
    runtime: process.env.VERCEL_ENV || (process.env.VERCEL ? 'vercel' : 'local'),
    configOk: envCheck.ok,
    configMissing: envCheck.missing,
    configWarnings: envCheck.warnings.length,
    env: {
      supabaseUrl: Boolean((process.env.SUPABASE_URL || '').trim()),
      supabaseServiceRoleKey: Boolean((process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()),
      supabaseDbUrl: Boolean((process.env.SUPABASE_DB_URL || '').trim()),
    },
  };

  // A process can start while a lazy schema initialization is still pending.
  // Do not report healthy merely because the driver object exists: execute a
  // real read so failed connection/schema initialization is visible to probes.
  try {
    await sql.get('SELECT 1 AS health_check');
    return res.status(200).json({
      status: 'ok',
      ...common,
    });
  } catch (err) {
    console.error('[health] database check failed:', (err as Error)?.message || 'unknown error');
    return res.status(503).json({
      status: 'degraded',
      ...common,
      databaseReady: false,
    });
  }
});
