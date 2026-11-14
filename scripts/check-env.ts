/**
 * Report production environment readiness without printing any secret value.
 *
 * This command reads the process environment only (never `.env`). Run it in the
 * deployment environment, or after `vercel env pull`, with `NODE_ENV=production`.
 *
 * Usage:
 *   $env:NODE_ENV='production'
 *   npm run check:env
 */

import { checkProductionEnv } from '../src/lib/production-env';

const production = (process.env.NODE_ENV || '').toLowerCase() === 'production';
const result = checkProductionEnv();
if (!production) {
  console.log('[env] NODE_ENV is not production; production requirements are not enforced.');
  console.log('[env] Re-run with NODE_ENV=production to check a production environment.');
} else if (result.ok) {
  console.log('[env] required production variables are present.');
} else {
  console.error(`[env] missing: ${result.missing.join(', ')}`);
}
for (const warning of result.warnings) console.warn(`[env] warning: ${warning}`);

process.exitCode = production && !result.ok ? 1 : 0;
