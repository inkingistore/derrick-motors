/**
 * Attach the Meta app to a WhatsApp Business Account (WABA).
 *
 * Meta requires the app to be subscribed to the WABA before webhook events for
 * that account are delivered. This command lists the current subscriptions and,
 * with `--apply`, subscribes the app associated with the access token.
 *
 * It never sends a message and never prints the access token. The app-level
 * webhook callback URL and subscribed fields are configured in the Meta App
 * Dashboard; `npm run meta:check` verifies the callback challenge.
 *
 * Usage:
 *   $env:WA_ACCESS_TOKEN='...'
 *   $env:WA_WABA_ID='987654321098765'
 *   npm run meta:subscribe            # list only (dry run)
 *   npm run meta:subscribe -- --apply # subscribe the app
 */

import dotenv from 'dotenv';
import { existsSync } from 'node:fs';

// Load local secrets from .env.local (gitignored) if present. Existing
// environment variables take precedence. No values are printed.
if (existsSync('.env.local')) {
  dotenv.config({ path: '.env.local' });
}

process.env.DB_PATH = ':memory:';
delete process.env.DATABASE_URL;
delete process.env.SUPABASE_DB_URL;
delete process.env.DB_ENGINE;

function apiVersion(): string {
  return (process.env.WA_API_VERSION || 'v26.0').trim() || 'v26.0';
}

async function graph(path: string, init: RequestInit = {}): Promise<any> {
  const token = (process.env.WA_ACCESS_TOKEN || '').trim();
  const whatsapp = await import('../src/services/whatsapp.js');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`${whatsapp.metaGraphBaseUrl()}/${apiVersion()}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) },
      signal: controller.signal,
    });
    let data: any = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok || data?.error) {
      throw new Error(data?.error?.message || `Meta returned HTTP ${response.status}`);
    }
    return data;
  } catch (err) {
    if (controller.signal.aborted) throw new Error('Meta request timed out');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has('--help') || args.has('-h')) {
    console.log('Usage: npm run meta:subscribe -- [--apply]\n\nWithout --apply this command only lists current subscriptions.');
    return;
  }

  const token = (process.env.WA_ACCESS_TOKEN || '').trim();
  const wabaId = (process.env.WA_WABA_ID || '').trim();
  if (!token) throw new Error('WA_ACCESS_TOKEN is required');
  if (!/^\d{5,30}$/.test(wabaId)) {
    throw new Error('WA_WABA_ID is required and must be a numeric WhatsApp Business Account ID');
  }

  const whatsapp = await import('../src/services/whatsapp.js');
  console.log(`[meta] graph origin: ${whatsapp.metaGraphBaseUrl()}`);
  console.log(`[meta] WABA: ${wabaId}`);

  const current = await graph(`/${wabaId}/subscribed_apps`);
  const apps = Array.isArray(current?.data) ? current.data : [];
  console.log(`[meta] subscribed apps: ${apps.length}`);
  for (const app of apps) {
    const data = app?.whatsapp_business_api_data || app;
    console.log(`  - ${data?.id || 'unknown'} ${data?.name || ''}`.trim());
  }

  if (apps.length > 0) {
    console.log('[meta] already subscribed; no change needed.');
    return;
  }
  if (!args.has('--apply')) {
    console.log('[meta] dry run: re-run with --apply to subscribe this app to the WABA.');
    return;
  }

  const result = await graph(`/${wabaId}/subscribed_apps`, { method: 'POST' });
  if (!result?.success) throw new Error('Meta did not confirm the subscription');
  console.log('[meta] subscribed. Confirm the app webhook callback URL and fields in the Meta App Dashboard.');
}

main().catch((err) => {
  console.error(`[meta] failed: ${(err as Error)?.message || 'unknown error'}`);
  process.exitCode = 1;
});
