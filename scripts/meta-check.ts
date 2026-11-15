/**
 * Read-only Meta WhatsApp configuration check.
 *
 * Verifies, without sending a message:
 *  - the Graph API origin and token can read the configured phone number;
 *  - the WABA template catalogue is readable (counts only, no secrets);
 *  - the public webhook answers Meta's verification challenge.
 *
 * It deliberately detaches from any database URL before importing the WhatsApp
 * service, so a Meta check can never open a production database connection.
 *
 * Usage:
 *   $env:WA_ACCESS_TOKEN='...'
 *   $env:WA_PHONE_NUMBER_ID='123456789012345'
 *   $env:WA_WABA_ID='987654321098765'
 *   $env:WA_VERIFY_TOKEN='...'
 *   $env:PUBLIC_BASE_URL='https://www.derrickmotors.rw'
 *   npm run meta:check
 */

import dotenv from 'dotenv';
import { existsSync } from 'node:fs';

// Load local secrets from .env.local (gitignored) if present, so Meta checks
// can run without exporting every variable in the shell. Existing environment
// variables take precedence. No values are printed.
if (existsSync('.env.local')) {
  dotenv.config({ path: '.env.local' });
}

process.env.DB_PATH = ':memory:';
delete process.env.DATABASE_URL;
delete process.env.SUPABASE_DB_URL;
delete process.env.DB_ENGINE;

async function main(): Promise<void> {
  const token = (process.env.WA_ACCESS_TOKEN || '').trim();
  const phoneId = (process.env.WA_PHONE_NUMBER_ID || '').trim();
  const wabaId = (process.env.WA_WABA_ID || '').trim();
  const verifyToken = (process.env.WA_VERIFY_TOKEN || '').trim();
  if (!token) throw new Error('WA_ACCESS_TOKEN is required');

  const whatsapp = await import('../src/services/whatsapp.js');
  console.log(`[meta] graph origin: ${whatsapp.metaGraphBaseUrl()}`);

  if (phoneId) {
    const phone = await whatsapp.verifyMetaPhoneNumber(phoneId);
    console.log(`[meta] phone ${phoneId}: ${phone.display_phone_number || 'unknown number'} (${phone.verified_name || 'verified'})`);
  } else {
    console.warn('[meta] WA_PHONE_NUMBER_ID is not set; skipping the phone check.');
  }

  if (wabaId) {
    const templates = await whatsapp.fetchMetaMessageTemplates(wabaId);
    const approved = templates.filter((template) => String(template.status || '').toUpperCase() === 'APPROVED');
    console.log(`[meta] templates: ${templates.length} total, ${approved.length} approved`);
    for (const template of approved.slice(0, 10)) {
      console.log(`  - ${template.name} (${template.language})`);
    }
  } else {
    console.warn('[meta] WA_WABA_ID is not set; skipping the template check.');
  }

  const base = (process.env.PUBLIC_BASE_URL || process.env.SITE_URL || '').trim().replace(/\/+$/, '');
  if (base && verifyToken) {
    const challenge = `derrick-check-${Date.now()}`;
    const url = new URL(`${base}/api/whatsapp/webhook`);
    url.searchParams.set('hub.mode', 'subscribe');
    url.searchParams.set('hub.verify_token', verifyToken);
    url.searchParams.set('hub.challenge', challenge);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, { method: 'GET', signal: controller.signal });
      const body = (await response.text()).trim();
      if (!response.ok) throw new Error(`Webhook verification returned HTTP ${response.status}`);
      if (body !== challenge) throw new Error('Webhook verification returned the wrong challenge');
      console.log('[meta] public webhook challenge verified.');
    } catch (err) {
      if (controller.signal.aborted) throw new Error('Webhook verification timed out');
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  } else {
    console.warn('[meta] set PUBLIC_BASE_URL (or SITE_URL) and WA_VERIFY_TOKEN to check the webhook challenge.');
  }

  console.log('[meta] read-only checks passed.');
}

main().catch((err) => {
  console.error(`[meta] failed: ${(err as Error)?.message || 'unknown error'}`);
  process.exitCode = 1;
});
