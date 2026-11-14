/**
 * Production environment readiness.
 *
 * Returns names only, never values, so the result is safe to log or expose on a
 * health endpoint. The application refuses to start in production when a
 * required variable is missing; WhatsApp variables are warnings because the
 * owner may need to open the admin panel to register a number before Meta is
 * fully configured.
 */
export interface ProductionEnvCheck {
  ok: boolean;
  missing: string[];
  warnings: string[];
}

export function checkProductionEnv(env: NodeJS.ProcessEnv = process.env): ProductionEnvCheck {
  const production = (env.NODE_ENV || '').toLowerCase() === 'production';
  if (!production) return { ok: true, missing: [], warnings: [] };

  const missing: string[] = [];
  const warnings: string[] = [];

  const hasDb = Boolean((env.DATABASE_URL || env.SUPABASE_DB_URL || '').trim());
  if (!hasDb) missing.push('DATABASE_URL (or SUPABASE_DB_URL)');
  if ((env.DB_ENGINE || '').toLowerCase() !== 'postgres') missing.push('DB_ENGINE=postgres');
  if (!(env.ADMIN_PASSWORD || '').trim()) missing.push('ADMIN_PASSWORD');
  if (!(env.SESSION_SECRET || '').trim()) missing.push('SESSION_SECRET');
  if (!(env.CRON_SECRET || '').trim()) missing.push('CRON_SECRET');

  // WhatsApp can be configured after the first boot, so these are warnings.
  for (const key of ['WA_ACCESS_TOKEN', 'WA_VERIFY_TOKEN', 'WA_APP_SECRET']) {
    if (!(env[key] || '').trim()) warnings.push(`${key} is not set`);
  }
  if (!(env.WA_PHONE_NUMBER_ID || '').trim()) {
    warnings.push('WA_PHONE_NUMBER_ID is not set (or register a number in Admin > WhatsApp)');
  }

  const timeout = Number(env.WA_API_TIMEOUT_MS || 15000);
  if (!Number.isFinite(timeout) || timeout < 1000 || timeout > 30000) {
    warnings.push('WA_API_TIMEOUT_MS must be between 1000 and 30000');
  }
  const version = (env.WA_API_VERSION || 'v26.0').trim();
  if (!/^v\d+\.\d+$/.test(version)) warnings.push('WA_API_VERSION must look like v26.0');

  const graph = (env.WA_GRAPH_BASE_URL || '').trim().replace(/\/+$/, '');
  if (graph && graph !== 'https://graph.facebook.com') {
    missing.push('WA_GRAPH_BASE_URL must be https://graph.facebook.com in production');
  }

  return { ok: missing.length === 0, missing, warnings };
}

export function assertProductionEnv(env: NodeJS.ProcessEnv = process.env): void {
  const result = checkProductionEnv(env);
  if (!result.ok) {
    throw new Error(`Production environment is incomplete: ${result.missing.join(', ')}`);
  }
  for (const warning of result.warnings) console.warn(`[config] ${warning}`);
}
