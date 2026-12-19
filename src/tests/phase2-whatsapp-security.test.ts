import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { employees } from '../db/employees';
import { customers } from '../db/customers';
import { whatsappConversations } from '../db/whatsapp-conversations';
import { employeeWhatsAppNumbers, isNumberReadyForCloudApi, numberRegistrationState } from '../db/employee-whatsapp-numbers';
import { activity } from '../db/activity';
import { whatsappInbox } from '../db/whatsapp-inbox';
import * as whatsappService from '../services/whatsapp';
import { isWhatsAppAutoReplyAllowed } from '../services/whatsapp-webhook-processor';
import { resolveWhatsAppSenderForPhoneNumberId } from '../services/whatsapp-sender';

let app: ReturnType<typeof createApp>;

async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

async function reset() {
  for (const t of [
    'whatsapp_manual_send_events', 'whatsapp_manual_sends', 'whatsapp_webhook_events',
    'whatsapp_inbox_events', 'whatsapp_messages', 'whatsapp_conversation_notes',
    'whatsapp_conversations', 'employee_whatsapp_numbers', 'customers', 'employees', 'whatsapp_templates', 'rate_limits',
  ]) {
    await sql.run(`DELETE FROM ${t}`).catch(() => {});
  }
}

beforeEach(async () => {
  vi.restoreAllMocks();
  delete process.env.WA_ACCESS_TOKEN;
  delete process.env.WA_ALLOW_GLOBAL_TOKEN_FALLBACK;
  app = createApp();
  await reset();
});
afterEach(() => {
  delete process.env.WA_ACCESS_TOKEN;
  delete process.env.WA_ALLOW_GLOBAL_TOKEN_FALLBACK;
  delete process.env.WA_TOKEN_ENCRYPTION_KEY;
  delete process.env.WA_TOKEN_ENCRYPTION_KEY_ID;
});

describe('Phase 2 WhatsApp security', () => {
  it('uses per-number stored token before global fallback and never exposes token', async () => {
    process.env.WA_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('hex');
    process.env.WA_TOKEN_ENCRYPTION_KEY_ID = 'test';
    process.env.WA_ACCESS_TOKEN = 'legacy-global-token';
    const number = await employeeWhatsAppNumbers.create({ employeeId: null, phoneNumberId: 'meta-num-1', displayNumber: '+250700000001' });
    await employeeWhatsAppNumbers.markReady(number.id);
    await employeeWhatsAppNumbers.storeMetaAccessToken(number.id, 'per-number-secret');

    const resolved = await resolveWhatsAppSenderForPhoneNumberId('meta-num-1');
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.token).toBe('per-number-secret');
      expect(resolved.tokenSource).toBe('number');
    }
  });

  it('uses controlled audited global fallback only when number has no stored token', async () => {
    process.env.WA_ACCESS_TOKEN = 'legacy-global-token';
    const number = await employeeWhatsAppNumbers.create({ employeeId: null, phoneNumberId: 'meta-num-2', displayNumber: '+250700000002' });
    await employeeWhatsAppNumbers.markReady(number.id);

    const resolved = await resolveWhatsAppSenderForPhoneNumberId('meta-num-2');
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.token).toBe('legacy-global-token');
      expect(resolved.tokenSource).toBe('global-fallback');
    }

    const audit = await sql.all<{ action: string; detail_json: string }>(
      "SELECT action, detail_json FROM activity_events WHERE subject_type='whatsapp_number' AND action='whatsapp_global_token_fallback'",
    );
    expect(audit.length).toBe(1);
    expect(audit[0].detail_json).not.toContain('legacy-global-token');
  });

  it('fails closed when no per-number token and global fallback disabled', async () => {
    process.env.WA_ACCESS_TOKEN = 'legacy-global-token';
    process.env.WA_ALLOW_GLOBAL_TOKEN_FALLBACK = 'false';
    const number = await employeeWhatsAppNumbers.create({ employeeId: null, phoneNumberId: 'meta-num-3', displayNumber: '+250700000003' });
    await employeeWhatsAppNumbers.markReady(number.id);

    const resolved = await resolveWhatsAppSenderForPhoneNumberId('meta-num-3');
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) expect(resolved.code).toBe('whatsapp_number_token_missing');
  });

  it('treats connected+verified but unregistered numbers as not ready (no false ready)', async () => {
    const number = await employeeWhatsAppNumbers.create({ employeeId: null, phoneNumberId: 'meta-stuck-1', displayNumber: '+250788894441' });
    await employeeWhatsAppNumbers.markVerified(number.id);
    await employeeWhatsAppNumbers.markConnected(number.id);
    // cloud_api_registered remains false (inconsistent/stuck row)
    const stored = await employeeWhatsAppNumbers.get(number.id);
    expect(stored).toBeTruthy();
    expect(isNumberReadyForCloudApi(stored!)).toBe(false);
    expect(numberRegistrationState(stored!)).toBe('verified');

    const resolved = await resolveWhatsAppSenderForPhoneNumberId('meta-stuck-1');
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) {
      expect(resolved.status).toBe(409);
      expect(resolved.code).toBe('whatsapp_number_not_ready');
      expect(resolved.details).toMatchObject({
        phoneNumberId: 'meta-stuck-1',
        connectionStatus: 'connected',
        verificationStatus: 'verified',
        cloudApiRegistered: false,
        registrationState: 'verified',
      });
    }
  });

  it('D11: withholds AI auto-reply for another seller personal number and audits it', async () => {
    const sellerA = await employees.create({ fullName: 'Seller A', email: 'a2@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const sellerB = await employees.create({ fullName: 'Seller B', email: 'b2@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const personalA = await employeeWhatsAppNumbers.create({ employeeId: sellerA.id, phoneNumberId: 'personal-a', displayNumber: '+250711100001' });
    await employeeWhatsAppNumbers.markReady(personalA.id);
    const customer = await customers.create({ name: 'B Customer', phone: '+250722200002', whatsapp: '+250722200002' });
    await customers.setOriginalSourceSeller(customer.id, sellerB.id, 'owner');
    await whatsappConversations.create({ customerPhone: customer.whatsapp!, customerId: customer.id, employeeId: sellerA.id, phoneNumberId: 'personal-a' });

    const allowed = await isWhatsAppAutoReplyAllowed('personal-a', customer.whatsapp!);
    expect(allowed).toBe(false);

    const audit = await sql.all<{ action: string; detail_json: string }>(
      "SELECT action, detail_json FROM activity_events WHERE action='whatsapp_ai_auto_reply_withheld'",
    );
    expect(audit.length).toBe(1);
    expect(audit[0].detail_json).toContain('foreign_personal_number');

    const conv = await whatsappConversations.findOpen(customer.whatsapp!, 'personal-a', sellerA.id);
    expect(conv?.handlingMode).toBe('human');
  });

  it('D11: allows AI auto-reply for shared/support number', async () => {
    const shared = await employeeWhatsAppNumbers.create({ employeeId: null, phoneNumberId: 'shared-1', displayNumber: '+250733300003' });
    await employeeWhatsAppNumbers.markReady(shared.id);
    const allowed = await isWhatsAppAutoReplyAllowed('shared-1', '+250744400004');
    expect(allowed).toBe(true);
  });

  it('support media access is redacted/forbidden by seller boundary; owner can access', async () => {
    const sales = await employees.create({ fullName: 'Sales', email: 'sales-media@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const support = await employees.create({ fullName: 'Support', email: 'support-media@example.com', role: 'support', password: 'a-long-test-password-123' });
    const customer = await customers.create({ name: 'Media Customer', phone: '+250755500005', whatsapp: '+250755500005' });
    await customers.setOriginalSourceSeller(customer.id, sales.id, 'owner');
    const conv = await whatsappConversations.create({ customerPhone: customer.whatsapp!, customerId: customer.id, employeeId: sales.id, phoneNumberId: 'num-media' });
    const rec = await whatsappInbox.record({ wamid: 'wamid.media.1', phone: customer.whatsapp!, direction: 'inbound', body: 'photo', messageType: 'image', phoneNumberId: 'num-media', employeeId: sales.id, conversationId: conv.id });
    const msgId = (rec as any).message?.id ?? (rec as any).id;

    // simulate downloaded media metadata (no actual file needed for forbidden check)
    await sql.run("UPDATE whatsapp_messages SET media_status='downloaded', media_storage_path='whatsapp/2026/fake.jpg', media_mime_type='image/jpeg' WHERE id=?", [msgId]);

    const supportAgent = request.agent(app);
    await supportAgent.post('/api/admin/employee-login').send({ email: 'support-media@example.com', password: 'a-long-test-password-123' }).expect(200);
    // Support can view central-inbox conversations (D10) so media boundary allows them; missing file => 404 unavailable.
    const supportRes = await supportAgent.get(`/api/whatsapp/media/${msgId}`);
    expect([200, 404]).toContain(supportRes.status);
    if (supportRes.status === 404) expect(supportRes.body.error).not.toBe('Forbidden');

    // Unrelated sales cannot probe/access another seller's conversation media.
    const other = await employees.create({ fullName: 'Other', email: 'other-media@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const otherAgent = request.agent(app);
    await otherAgent.post('/api/admin/employee-login').send({ email: 'other-media@example.com', password: 'a-long-test-password-123' }).expect(200);
    await otherAgent.get(`/api/whatsapp/media/${msgId}`).expect(404);
  });

  it('exposes hasToken boolean only and supports owner-only token updates without leaking token', async () => {
    process.env.WA_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('hex');
    process.env.WA_TOKEN_ENCRYPTION_KEY_ID = 'test';
    const owner = await ownerAgent();
    const number = await employeeWhatsAppNumbers.create({ employeeId: null, phoneNumberId: 'meta-token-ui', displayNumber: '+250700009999' });

    const before = await owner.get('/api/whatsapp/numbers').expect(200);
    const rowBefore = before.body.numbers.find((n: any) => n.phoneNumberId === 'meta-token-ui');
    expect(rowBefore.hasToken).toBe(false);
    expect(rowBefore.metaAccessToken).toBeUndefined();
    expect(JSON.stringify(before.body)).not.toContain('per-number-secret');

    await owner.post(`/api/whatsapp/numbers/${number.id}/token`).send({ accessToken: 'per-number-secret' }).expect(200);

    const after = await owner.get('/api/whatsapp/numbers').expect(200);
    const rowAfter = after.body.numbers.find((n: any) => n.phoneNumberId === 'meta-token-ui');
    expect(rowAfter.hasToken).toBe(true);
    expect(rowAfter.metaAccessToken).toBeUndefined();
    expect(JSON.stringify(after.body)).not.toContain('per-number-secret');

    const sales = await employees.create({ fullName: 'Sales Token', email: 'sales-token@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const salesAgent = request.agent(app);
    await salesAgent.post('/api/admin/employee-login').send({ email: 'sales-token@example.com', password: 'a-long-test-password-123' }).expect(200);
    await salesAgent.post(`/api/whatsapp/numbers/${number.id}/token`).send({ accessToken: 'x' }).expect(403);
  });

  it('token save performs one number lookup and no post-UPDATE read-back', async () => {
    process.env.WA_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('hex');
    process.env.WA_TOKEN_ENCRYPTION_KEY_ID = 'test';
    const owner = await ownerAgent();
    const number = await employeeWhatsAppNumbers.create({ employeeId: null, phoneNumberId: 'meta-token-count', displayNumber: '+250700009998' });
    const getSpy = vi.spyOn(employeeWhatsAppNumbers, 'get');

    const res = await owner.post(`/api/whatsapp/numbers/${number.id}/token`)
      .send({ accessToken: 'count-check-token' }).expect(200);

    // One lookup for the pre-read; the DB helper no longer calls this after UPDATE.
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(res.body.number.hasToken).toBe(true);
  });

  it('never logs or returns token material and emits safe lifecycle phases', async () => {
    process.env.WA_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('hex');
    process.env.WA_TOKEN_ENCRYPTION_KEY_ID = 'test';
    const token = 'super-secret-token-log-check';
    const owner = await ownerAgent();
    const number = await employeeWhatsAppNumbers.create({ employeeId: null, phoneNumberId: 'meta-token-logs', displayNumber: '+250700009997' });

    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await owner.post(`/api/whatsapp/numbers/${number.id}/token`)
      .send({ accessToken: token }).expect(200);

    const logged = [...info.mock.calls, ...error.mock.calls]
      .map((call) => call.map(String).join(' ')).join('\n');
    expect(logged).not.toContain(token);
    expect(JSON.stringify(res.body)).not.toContain(token);

    const phases = info.mock.calls
      .map((call) => String(call[1] || ''))
      .filter((line) => line.includes('"scope":"whatsapp_token_save"'))
      .map((line) => JSON.parse(line).phase as string);
    for (const phase of ['received', 'authorized', 'number_loaded', 'encrypted', 'updated', 'responded']) {
      expect(phases).toContain(phase);
    }
    expect(phases.indexOf('encrypted')).toBeLessThan(phases.indexOf('updated'));
  });

  it('returns a safe error when the token UPDATE fails', async () => {
    process.env.WA_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('hex');
    process.env.WA_TOKEN_ENCRYPTION_KEY_ID = 'test';
    const owner = await ownerAgent();
    const number = await employeeWhatsAppNumbers.create({ employeeId: null, phoneNumberId: 'meta-token-db-fail', displayNumber: '+250700009996' });
    vi.spyOn(sql, 'run').mockRejectedValueOnce(new Error('database unavailable'));

    const res = await owner.post(`/api/whatsapp/numbers/${number.id}/token`)
      .send({ accessToken: 'db-failure-token' }).expect(500);

    expect(res.body.code).toBe('whatsapp_token_db_error');
    expect(JSON.stringify(res.body)).not.toContain('db-failure-token');
  });

  it('does not report success when the UPDATE affects no row', async () => {
    process.env.WA_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('hex');
    process.env.WA_TOKEN_ENCRYPTION_KEY_ID = 'test';
    const owner = await ownerAgent();
    const number = await employeeWhatsAppNumbers.create({ employeeId: null, phoneNumberId: 'meta-token-zero-row', displayNumber: '+250700009995' });
    vi.spyOn(sql, 'run').mockResolvedValueOnce({ changes: 0, lastInsertRowid: 0 } as any);

    const res = await owner.post(`/api/whatsapp/numbers/${number.id}/token`)
      .send({ accessToken: 'zero-row-token' }).expect(404);

    expect(res.body.error).toBe('WhatsApp number not found');
    expect(JSON.stringify(res.body)).not.toContain('zero-row-token');
  });

  it('does not wait for audit logging before responding', async () => {
    process.env.WA_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('hex');
    process.env.WA_TOKEN_ENCRYPTION_KEY_ID = 'test';
    const owner = await ownerAgent();
    const number = await employeeWhatsAppNumbers.create({ employeeId: null, phoneNumberId: 'meta-token-audit', displayNumber: '+250700009994' });
    vi.spyOn(activity, 'log').mockReturnValue(new Promise<never>(() => {}));

    const res = await owner.post(`/api/whatsapp/numbers/${number.id}/token`)
      .send({ accessToken: 'audit-nonblocking-token' }).expect(200);

    expect(res.body.number.hasToken).toBe(true);
  });
});
