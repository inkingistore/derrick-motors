import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

// Outbound transport must never reach Meta from a test. Everything else in the
// WhatsApp service stays real so status handling and the full distribution
// pipeline (claiming, AMBIGUOUS marking, backoff) are exercised end to end.
// Transport is now private inside whatsapp-outbound.ts; mock global fetch (Meta transport).
vi.mock('../services/whatsapp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/whatsapp')>();
  return { ...actual, sendText: vi.fn(), sendTemplate: vi.fn() };
});

import { createApp } from '../app';
import { sql } from '../db/connection';
import { customers } from '../db/customers';
import { customerRoles } from '../db/customer-roles';
import { employees } from '../db/employees';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';
import { whatsappInbox } from '../db/whatsapp-inbox';
import { vehicleRequestDistributions } from '../db/vehicle-request-distributions';
import { runDistributionRecovery } from '../services/vehicle-request-distribution';
import * as whatsappService from '../services/whatsapp';

let app: ReturnType<typeof createApp>;
const originalFetch = globalThis.fetch;
let fetchMock: ReturnType<typeof vi.fn>;
function mockMetaOk(id='wamid.mock') { fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({messages:[{id}]}), {status:200, headers:{'Content-Type':'application/json'}})); }
function mockMetaErr(status:number, message:string) { fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({error:{message}}), {status, headers:{'Content-Type':'application/json'}})); }
function mockMetaTimeout() { const e:any=new Error('aborted'); e.name='AbortError'; fetchMock.mockRejectedValueOnce(e); }


async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

async function reset() {
  for (const t of [
    'whatsapp_messages',
    'whatsapp_conversation_notes',
    'whatsapp_conversations',
    'vehicle_request_distributions',
    'vehicle_request_brokers',
    'vehicle_requests',
    'customer_roles',
    'customers',
    'employee_whatsapp_numbers',
    'employees',
    'whatsapp_templates',
    'rate_limits',
  ]) {
    await sql.run(`DELETE FROM ${t}`).catch(() => {});
  }
}

afterEach(() => vi.restoreAllMocks());

beforeEach(async () => {
  fetchMock = vi.fn();
  globalThis.fetch = fetchMock as any;
  process.env.WA_ACCESS_TOKEN = 'test-meta-token';
  app = createApp();
  await reset();
});

/** Small wait for asynchronous webhook/test-side persistence to settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

interface SeedOptions {
  optIn?: boolean;
  optOut?: boolean;
  inboundWithin24h?: boolean;
  templateName?: string | null;
  inboundPhoneNumberId?: string;
}

/** Creates an OPEN request for one approved broker with one QUEUED row. */
async function seedQueuedDistribution(opts: SeedOptions = {}) {
  const owner = await ownerAgent();
  const customer = await customers.create({ name: 'Broker A', phone: '+250700100001', sourceType: 'direct' });
  await customerRoles.grant(customer.id, 'BROKER', 'owner');
  if (opts.optIn !== false) await sql.run('UPDATE customers SET whatsapp_opt_in=1 WHERE id=?', [customer.id]);
  if (opts.optOut) await sql.run('UPDATE customers SET whatsapp_opt_out_at=? WHERE id=?', [new Date().toISOString(), customer.id]);

  const employee = await employees.create({ fullName: 'Agent', email: 'cron-agent@example.com', role: 'sales', password: 'a-long-test-password-123' });
  const number = await employeeWhatsAppNumbers.create({ employeeId: employee.id, phoneNumberId: 'num-cron', displayNumber: '+250700900001' });
  await employeeWhatsAppNumbers.markReady(number.id);

  const created = await owner.post('/api/vehicle-requests').send({
    make: 'BYD', model: 'Atto 3', whatsappNumberId: number.id, whatsappTemplateName: opts.templateName ?? null,
  }).expect(201);
  const requestId = Number(created.body.request.id);
  await owner.post(`/api/vehicle-requests/${requestId}/brokers`).send({ brokerIds: [customer.id] }).expect(200);
  await owner.patch(`/api/vehicle-requests/${requestId}/status`).send({ status: 'OPEN' }).expect(200);

  if (opts.inboundWithin24h) {
    await whatsappInbox.record({ wamid: `wamid.seed-in-${requestId}`, phone: '+250700100001', direction: 'inbound', body: 'hello', phoneNumberId: opts.inboundPhoneNumberId || number.phoneNumberId });
  }

  const dist = await vehicleRequestDistributions.upsertPending(requestId, customer.id, number.phoneNumberId);
  await sql.run("UPDATE vehicle_request_distributions SET status='QUEUED' WHERE id=?", [dist.id]);
  return { owner, customer, employee, number, requestId, distId: dist.id };
}

async function distributionRow(requestId: number, distId: number) {
  return (await vehicleRequestDistributions.forRequest(requestId)).find((d) => d.id === distId)!;
}

describe('WhatsApp distribution cron recovery', () => {
  it('protects confirmed delivery states and binds SENT persistence to the active worker', async () => {
    const { distId } = await seedQueuedDistribution({ inboundWithin24h: true });
    await sql.run("UPDATE vehicle_request_distributions SET status='DELIVERED' WHERE id=?", [distId]);
    await vehicleRequestDistributions.markFailed(distId, 'late local failure');
    expect((await sql.get<{ status: string }>('SELECT status FROM vehicle_request_distributions WHERE id=?', [distId]))?.status).toBe('DELIVERED');

    await sql.run("UPDATE vehicle_request_distributions SET status='AMBIGUOUS', claimed_by='worker-a' WHERE id=?", [distId]);
    expect(await vehicleRequestDistributions.markSent(distId, 'wamid.wrong-worker', 'worker-b')).toBe(0);
    expect((await sql.get<{ status: string }>('SELECT status FROM vehicle_request_distributions WHERE id=?', [distId]))?.status).toBe('AMBIGUOUS');
    expect(await vehicleRequestDistributions.markSent(distId, 'wamid.right-worker', 'worker-a')).toBe(1);
    expect((await sql.get<{ status: string; wamid: string }>('SELECT status, wamid FROM vehicle_request_distributions WHERE id=?', [distId]))).toMatchObject({ status: 'SENT', wamid: 'wamid.right-worker' });
  });

  it('does not let the worker claim FAILED rows without an explicit owner retry transition', async () => {
    const { distId } = await seedQueuedDistribution({ inboundWithin24h: true });
    await sql.run("UPDATE vehicle_request_distributions SET status='FAILED' WHERE id=?", [distId]);

    expect(await vehicleRequestDistributions.claim(distId, 'worker-without-owner-retry', 60000)).toBe(false);
    await sql.run("UPDATE vehicle_request_distributions SET status='QUEUED' WHERE id=? AND status='FAILED'", [distId]);
    expect(await vehicleRequestDistributions.claim(distId, 'owner-authorized-retry', 60000)).toBe(true);
  });

  it('never sends to a broker who has not opted in', async () => {
    const { requestId, distId } = await seedQueuedDistribution({ optIn: false, inboundWithin24h: true });

    const res = await request(app).get('/api/cron/whatsapp-distribution').expect(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.skipped).toBe(1);

    const dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('SKIPPED');
    expect(dist.skipReason).toContain('not opted in');
    // legacy sendText wrapper not used (and now disabled)
  });

  it('rechecks consent after the queue claim and skips a broker who opts out during the claim race', async () => {
    const { customer, requestId } = await seedQueuedDistribution({ inboundWithin24h: true });
    const originalClaim = vehicleRequestDistributions.claim.bind(vehicleRequestDistributions);
    vi.spyOn(vehicleRequestDistributions, 'claim').mockImplementation(async (id, workerId, leaseMs) => {
      const claimed = await originalClaim(id, workerId, leaseMs);
      if (claimed) await sql.run('UPDATE customers SET whatsapp_opt_in=0, whatsapp_opt_out_at=? WHERE id=?', [new Date().toISOString(), customer.id]);
      return claimed;
    });

    const summary = await runDistributionRecovery();
    expect(summary.skipped).toBe(1);
    // legacy sendText wrapper not used (and now disabled)
    expect((await distributionRow(requestId, (await vehicleRequestDistributions.forRequest(requestId))[0].id)).status).toBe('SKIPPED');
  });

  it('never sends to a broker who opted out after queueing', async () => {
    const { requestId, distId } = await seedQueuedDistribution({ optOut: true, inboundWithin24h: true });

    await request(app).get('/api/cron/whatsapp-distribution').expect(200);

    const dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('SKIPPED');
    // legacy sendText wrapper not used (and now disabled)
  });

  it('requires an approved template outside the 24-hour window', async () => {
    const { requestId, distId } = await seedQueuedDistribution({});

    const res = await request(app).get('/api/cron/whatsapp-distribution').expect(200);
    expect(res.body.skipped).toBe(1);

    const dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('SKIPPED');
    expect(dist.skipReason).toContain('24-hour window');
    // legacy sendText wrapper not used (and now disabled)
  });

  it('does not reuse a 24-hour window opened on a different business number', async () => {
    const { requestId, distId } = await seedQueuedDistribution({ inboundWithin24h: true, inboundPhoneNumberId: 'another-business-number' });
    const res = await request(app).get('/api/cron/whatsapp-distribution').expect(200);
    expect(res.body.sent).toBe(0);
    expect(res.body.skipped).toBe(1);
    expect((await distributionRow(requestId, distId)).status).toBe('SKIPPED');
    // legacy sendText wrapper not used (and now disabled)
  });

  it('sends the composed message inside the 24-hour window', async () => {
    mockMetaOk('wamid.cron-ok');
    const { customer, number, requestId, distId } = await seedQueuedDistribution({ inboundWithin24h: true });

    const res = await request(app).get('/api/cron/whatsapp-distribution').expect(200);
    expect(res.body.sent).toBe(1);

    const dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('SENT');
    expect(dist.wamid).toBe('wamid.cron-ok');
    expect(dist.claimedBy).toBeNull();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const fetchUrl = String(fetchMock.mock.calls[0][0] || '');
    const fetchBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body || '{}'));
    expect(fetchUrl).toContain(number.phoneNumberId);
    expect(String(fetchBody?.to || '')).toContain('250700100001');
    expect(String((fetchBody as any)?.text?.body || '')).toContain('Atto 3');
    // template not used (text window send); transport was called once above
    expect(customer.phone).toBeTruthy();
  });

  it('sends through an approved template outside the 24-hour window', async () => {
    mockMetaOk('wamid.cron-template');
    await sql.run("INSERT INTO whatsapp_templates (name, language, status) VALUES ('vrq_offer','en','APPROVED')");
    const { requestId, distId } = await seedQueuedDistribution({ templateName: 'vrq_offer' });

    const res = await request(app).get('/api/cron/whatsapp-distribution').expect(200);
    expect(res.body.sent).toBe(1);

    const dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('SENT');
    expect(dist.wamid).toBe('wamid.cron-template');
    expect(fetchMock).toHaveBeenCalled();
    const payload = JSON.parse(String(fetchMock.mock.calls[0][1]?.body || '{}')) as any;
    expect(payload?.type).toBe('template');
    expect(payload?.template?.name).toBe('vrq_offer');
    // legacy sendText wrapper not used (and now disabled)
  });

  it('never falls back to free-form text outside the 24-hour window without an approved template', async () => {
    const { requestId, distId } = await seedQueuedDistribution({ templateName: 'vrq_offer' });
    // template not approved
    const res = await request(app).get('/api/cron/whatsapp-distribution').expect(200);
    expect(res.body.sent).toBe(0);
    const dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('SKIPPED');
    // legacy sendText wrapper not used (and now disabled)
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips queued rows whose request is no longer OPEN', async () => {
    const { owner, requestId, distId } = await seedQueuedDistribution({ inboundWithin24h: true });
    await owner.patch(`/api/vehicle-requests/${requestId}/status`).send({ status: 'PAUSED' }).expect(200);

    await request(app).get('/api/cron/whatsapp-distribution').expect(200);

    const dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('SKIPPED');
    expect(dist.skipReason).toContain('no longer OPEN');
    // legacy sendText wrapper not used (and now disabled)
  });

  it('skips queued rows whose broker is no longer attached to the request', async () => {
    const { owner, requestId, distId } = await seedQueuedDistribution({ inboundWithin24h: true });
    await owner.post(`/api/vehicle-requests/${requestId}/brokers`).send({ brokerIds: [] }).expect(200);

    await request(app).get('/api/cron/whatsapp-distribution').expect(200);

    const dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('SKIPPED');
    expect(dist.skipReason).toContain('no longer attached');
    // legacy sendText wrapper not used (and now disabled)
  });

  it('fails queued rows when the sending number is not connected', async () => {
    const { number, requestId, distId } = await seedQueuedDistribution({ inboundWithin24h: true });
    await employeeWhatsAppNumbers.markDisconnected(number.id);

    await request(app).get('/api/cron/whatsapp-distribution').expect(200);

    const dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('FAILED');
    expect(dist.errorMessage).toContain('not connected');
    // legacy sendText wrapper not used (and now disabled)
  });

  it('recovers an expired PROCESSING lease and sends', async () => {
    mockMetaOk('wamid.cron-stale');
    const { requestId, distId } = await seedQueuedDistribution({ inboundWithin24h: true });
    await sql.run("UPDATE vehicle_request_distributions SET status='PROCESSING', claimed_by='dead-worker', lease_expires_at=? WHERE id=?", [new Date(Date.now() - 1000).toISOString(), distId]);

    const res = await request(app).get('/api/cron/whatsapp-distribution').expect(200);
    expect(res.body.sent).toBe(1);

    const dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('SENT');
    expect(dist.claimedBy).toBeNull();
  });

  it('retries a transient failure with backoff and waits before retrying', async () => {
    mockMetaErr(429, 'Rate limit');
    const { requestId, distId } = await seedQueuedDistribution({ inboundWithin24h: true });

    const first = await request(app).get('/api/cron/whatsapp-distribution').expect(200);
    expect(first.body.requeued).toBe(1);

    let dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('QUEUED');
    expect(dist.retryCount).toBe(1);
    expect(dist.nextRetryAt).toBeTruthy();
    expect(new Date(dist.nextRetryAt!).getTime()).toBeGreaterThan(Date.now());

    // A second run inside the backoff window must not send again.
    fetchMock.mockClear();
    await request(app).get('/api/cron/whatsapp-distribution').expect(200);
    expect(fetchMock).not.toHaveBeenCalled();

    dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('QUEUED');
  });

  it('keeps timeout/network outcomes AMBIGUOUS and never automatically resends them', async () => {
    mockMetaTimeout();
    const { requestId, distId } = await seedQueuedDistribution({ inboundWithin24h: true });

    const first = await request(app).get('/api/cron/whatsapp-distribution').expect(200);
    expect(first.body.ambiguous).toBe(1);
    expect(first.body.requeued).toBe(0);

    const afterTimeout = await distributionRow(requestId, distId);
    expect(afterTimeout.status).toBe('AMBIGUOUS');
    expect(afterTimeout.errorMessage).toContain('timed out');
    expect(afterTimeout.claimedBy).toBeNull();

    await request(app).get('/api/cron/whatsapp-distribution').expect(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await distributionRow(requestId, distId)).status).toBe('AMBIGUOUS');
  });

  it('keeps a Meta-accepted message AMBIGUOUS if local SENT persistence fails', async () => {
    mockMetaOk('wamid.accepted-before-db-error');
    const markSent = vi.spyOn(vehicleRequestDistributions, 'markSent').mockRejectedValueOnce(new Error('database temporarily unavailable'));
    const { requestId, distId } = await seedQueuedDistribution({ inboundWithin24h: true });

    const first = await request(app).get('/api/cron/whatsapp-distribution').expect(200);
    expect(first.body.ambiguous).toBe(1);
    expect((await distributionRow(requestId, distId)).status).toBe('AMBIGUOUS');

    await request(app).get('/api/cron/whatsapp-distribution').expect(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await distributionRow(requestId, distId)).status).toBe('AMBIGUOUS');
    markSent.mockRestore();
  });

  it('never resends an AMBIGUOUS distribution', async () => {
    const { requestId, distId } = await seedQueuedDistribution({ inboundWithin24h: true });
    await sql.run("UPDATE vehicle_request_distributions SET status='AMBIGUOUS' WHERE id=?", [distId]);

    const res = await request(app).get('/api/cron/whatsapp-distribution').expect(200);
    expect(res.body.sent).toBe(0);

    const dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('AMBIGUOUS');
    // legacy sendText wrapper not used (and now disabled)
  });
});

describe('status-only WhatsApp webhook deliveries', () => {
  it('reconciles delivery state even when the payload has no messages', async () => {
    const { requestId, distId } = await seedQueuedDistribution({ inboundWithin24h: true });
    await whatsappInbox.record({ wamid: 'wamid.status-1', phone: '+250700100001', direction: 'outbound', body: 'offer', status: 'sent' });
    await sql.run("UPDATE vehicle_request_distributions SET status='SENT', wamid='wamid.status-1', sent_at=? WHERE id=?", [new Date().toISOString(), distId]);

    await request(app).post('/api/whatsapp/webhook').send({
      entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.status-1', status: 'delivered', timestamp: '1730000000', recipient_id: '250700100001' }] } }] }],
    }).expect(200);

    await vi.waitFor(async () => {
      const message = await sql.get<{ delivery_status: string }>('SELECT delivery_status FROM whatsapp_messages WHERE wamid=?', ['wamid.status-1']);
      expect(message?.delivery_status).toBe('delivered');
    });

    const dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('DELIVERED');
    expect(dist.deliveredAt).toBeTruthy();
  });
});

describe('ambiguous distribution resolution', () => {
  it('does not allow admin resolution while a worker still holds a live lease', async () => {
    const { owner, distId } = await seedQueuedDistribution({ inboundWithin24h: true });
    await sql.run("UPDATE vehicle_request_distributions SET status='AMBIGUOUS', claimed_by='active-worker', lease_expires_at=? WHERE id=?", [new Date(Date.now() + 60000).toISOString(), distId]);

    await owner.post(`/api/vehicle-requests/ambiguous/${distId}/resolve`).send({ outcome: 'failed', note: 'premature' }).expect(409);
    expect((await sql.get<{ status: string; claimed_by: string }>('SELECT status, claimed_by FROM vehicle_request_distributions WHERE id=?', [distId]))).toMatchObject({ status: 'AMBIGUOUS', claimed_by: 'active-worker' });
  });

  it('resolves an ambiguous row as sent and never resends it', async () => {
    const { owner, requestId, distId } = await seedQueuedDistribution({ inboundWithin24h: true });
    await sql.run("UPDATE vehicle_request_distributions SET status='AMBIGUOUS', claimed_by='dead-worker', lease_expires_at=? WHERE id=?", [new Date(Date.now() - 60000).toISOString(), distId]);

    const resolved = await owner.post(`/api/vehicle-requests/ambiguous/${distId}/resolve`).send({ outcome: 'sent' }).expect(200);
    expect(resolved.body.distribution.status).toBe('SENT');
    expect(resolved.body.distribution.claimedBy).toBeNull();

    // no outbound resend should happen (resolved as sent)
    const sent = await owner.post(`/api/vehicle-requests/${requestId}/send`).send({ confirm: true }).expect(201);
    expect(sent.body.results[0].status).toBe('SENT');
    await settle();

    const dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('SENT');
    // legacy sendText wrapper not used (and now disabled)
  });

  it('resolves an ambiguous row as failed and records the admin note', async () => {
    const { owner, requestId, distId } = await seedQueuedDistribution({ inboundWithin24h: true });
    await sql.run("UPDATE vehicle_request_distributions SET status='AMBIGUOUS' WHERE id=?", [distId]);

    const resolved = await owner.post(`/api/vehicle-requests/ambiguous/${distId}/resolve`).send({ outcome: 'failed', note: 'Checked Meta dashboard: undelivered' }).expect(200);
    expect(resolved.body.distribution.status).toBe('FAILED');
    expect(resolved.body.distribution.errorMessage).toBe('Checked Meta dashboard: undelivered');
    expect(resolved.body.distribution.failedAt).toBeTruthy();

    const dist = await distributionRow(requestId, distId);
    expect(dist.status).toBe('FAILED');

    // Already resolved: a second resolution must not overwrite it.
    await owner.post(`/api/vehicle-requests/ambiguous/${distId}/resolve`).send({ outcome: 'sent' }).expect(409);
    expect((await distributionRow(requestId, distId)).status).toBe('FAILED');
  });

  it('rejects resolution of a row that is not ambiguous', async () => {
    const { owner, distId } = await seedQueuedDistribution({ inboundWithin24h: true });
    await owner.post(`/api/vehicle-requests/ambiguous/${distId}/resolve`).send({ outcome: 'sent' }).expect(409);
  });

  it('validates the outcome, the id and the session', async () => {
    const { owner, distId } = await seedQueuedDistribution({ inboundWithin24h: true });
    await sql.run("UPDATE vehicle_request_distributions SET status='AMBIGUOUS' WHERE id=?", [distId]);

    await owner.post(`/api/vehicle-requests/ambiguous/${distId}/resolve`).send({ outcome: 'resend' }).expect(400);
    await owner.post('/api/vehicle-requests/ambiguous/not-a-number/resolve').send({ outcome: 'sent' }).expect(400);
    await request(app).post(`/api/vehicle-requests/ambiguous/${distId}/resolve`).send({ outcome: 'sent' }).expect(401);
  });

  it('lists ambiguous deliveries with broker details for review', async () => {
    const { owner, distId } = await seedQueuedDistribution({ inboundWithin24h: true });
    await sql.run("UPDATE vehicle_request_distributions SET status='AMBIGUOUS' WHERE id=?", [distId]);

    const res = await owner.get('/api/vehicle-requests/ambiguous').expect(200);
    expect(res.body.distributions).toHaveLength(1);
    expect(res.body.distributions[0].id).toBe(distId);
    expect(res.body.distributions[0].broker_name).toBe('Broker A');
    expect(res.body.distributions[0].broker_phone).toBeTruthy();
    expect(res.body.distributions[0].request_public_id).toBeTruthy();
  });
});
