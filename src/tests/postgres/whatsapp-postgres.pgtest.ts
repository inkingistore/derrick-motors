import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from '../../db/connection';
import { engineSql } from '../../db/driver';
import { CUSTOMER_DDL } from '../../db/customer-ddl';
import { BROKER_APPLICATION_DDL } from '../../db/broker-application-ddl';
import { VEHICLE_REQUEST_DDL } from '../../db/vehicle-request-ddl';
// Same order as `src/app.ts`. This order is part of what is verified: a fresh
// PostgreSQL database must boot from it (finding F1).
import { ensureCrmSchema } from '../../db/crm-schema';
import { ensureCustomerSchema } from '../../db/customer-schema';
import { ensureEmployeeSchema } from '../../db/employee-schema';
import { ensureWorkSchema } from '../../db/work-schema';
import { ensureWhatsAppSchema } from '../../db/whatsapp-schema';
import { ensureBrokerApplicationSchema } from '../../db/broker-application-schema';
import { ensureVehicleRequestSchema } from '../../db/vehicle-request-schema';
import { customers } from '../../db/customers';
import { customerRoles } from '../../db/customer-roles';
import { vehicleRequests } from '../../db/vehicle-requests';
import { vehicleRequestDistributions } from '../../db/vehicle-request-distributions';
import { whatsappWebhookEvents } from '../../db/whatsapp-webhook-events';
import { whatsappManualSends } from '../../db/whatsapp-manual-sends';
import { PgDriver } from '../../db/pg-driver';

/**
 * PostgreSQL verification for the 17H–17J schema and the distribution queue.
 *
 * This suite runs **only** through `vitest.postgres.config.ts`
 * (`npm run test:postgres`), which requires `TEST_DATABASE_URL` and refuses any
 * target that is not provably disposable. It exercises the application's real
 * repository code against a real PostgreSQL server — not a reimplementation and
 * not SQLite — because the things under test are exactly the ones SQLite cannot
 * prove:
 *
 *   - the translated DDL executes and is idempotent;
 *   - additive columns (`whatsapp_opt_in*`, lease/retry fields) appear;
 *   - `UNIQUE` constraints really exist, not only the repository's pre-check;
 *   - a conditional `UPDATE` claims a queued row exactly once under two
 *     concurrent workers;
 *   - an expired lease is recovered while a live one is left alone;
 *   - AMBIGUOUS is settled only by an explicit decision or a real receipt;
 *   - a transaction rolls back completely.
 *
 * The schema itself is left in place (the database is disposable); the rows this
 * suite creates are deleted afterwards so it can be re-run. See
 * `docs/POSTGRES-VERIFICATION.md`.
 */

const TARGET = (process.env.DATABASE_URL || '').trim();

/** Defence in depth: the config already refused, but never query without it. */
function assertDisposable(url: string): void {
  const host = new URL(url).hostname.toLowerCase();
  const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
  const allowHost = (process.env.PG_GATE_ALLOW_HOST || '').trim().toLowerCase();
  if (host.includes('supabase')) {
    throw new Error(`refusing: database host ${host} is Supabase, which is never disposable`);
  }
  if (!loopback && host !== allowHost) {
    throw new Error(`refusing: database host ${host} is not loopback and not named in PG_GATE_ALLOW_HOST`);
  }
}

async function refusal(promise: Promise<unknown>): Promise<{ code?: string }> {
  try {
    await promise;
    return {};
  } catch (err) {
    return err as { code?: string };
  }
}

let customerId = 0;
let brokerId = 0;
let requestId = 0;
let distributionId = 0;
const webhookEventIds: number[] = [];

beforeAll(async () => {
  assertDisposable(TARGET);
  expect(sql.engine).toBe('postgres');

  // Exactly `createApp()`'s order. `crm-schema` now queues the customer schema
  // before its own DDL (finding F1, fixed), so a fresh database boots from the
  // application's real order — which is what this run proves.
  ensureCrmSchema();
  ensureCustomerSchema();
  ensureEmployeeSchema();
  ensureWorkSchema();
  ensureWhatsAppSchema();
  ensureBrokerApplicationSchema();
  ensureVehicleRequestSchema();

  // First query runs the whole init chain, i.e. every DDL statement.
  await sql.all('SELECT 1');

  const tables = (
    await sql.all<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
    )
  ).map((row) => row.table_name);
  for (const table of [
    'customers',
    'customer_roles',
    'broker_applications',
    'employee_whatsapp_numbers',
    'vehicle_requests',
    'vehicle_request_brokers',
    'vehicle_request_distributions',
    'whatsapp_templates',
    'whatsapp_webhook_events',
    'whatsapp_manual_sends',
  ]) {
    expect(tables, `missing table ${table}`).toContain(table);
  }

  const customer = await customers.create({ name: 'Gate Customer', phone: '+250700000901' }, 'gate');
  customerId = customer.id;
  const broker = await customers.create(
    { name: 'Gate Broker', phone: '+250700000902', whatsapp: '+250700000902' },
    'gate'
  );
  brokerId = broker.id;

  await customerRoles.grant(brokerId, 'BROKER', 'gate');

  const request = await vehicleRequests.create({ make: 'BYD', model: 'Qin', status: 'OPEN' }, 'gate');
  if (!request) throw new Error('vehicle request was not created');
  requestId = request.id;
  await vehicleRequests.setBrokers(requestId, [brokerId]);

  const distribution = await vehicleRequestDistributions.upsertPending(requestId, brokerId, 'gate-phone-number');
  distributionId = distribution.id;
});

afterAll(async () => {
  // Delete only the rows this suite created; the schema stays for inspection.
  try {
    for (const eventId of webhookEventIds) await sql.run('DELETE FROM whatsapp_webhook_events WHERE id=?', [eventId]);
    await sql.run("DELETE FROM whatsapp_manual_sends WHERE idempotency_key LIKE 'pg-%'");
    if (requestId) {
      await sql.run('DELETE FROM vehicle_request_distributions WHERE request_id=?', [requestId]);
      await sql.run('DELETE FROM vehicle_request_brokers WHERE request_id=?', [requestId]);
      await sql.run('DELETE FROM vehicle_requests WHERE id=?', [requestId]);
    }
    if (customerId || brokerId) {
      const ids = [customerId, brokerId].filter(Boolean);
      await sql.run(`DELETE FROM customer_roles WHERE customer_id IN (${ids.map(() => '?').join(',')})`, ids);
      await sql.run(`DELETE FROM activity_events WHERE subject_type='customer' AND subject_id IN (${ids.map(() => '?').join(',')})`, ids);
      await sql.run(`DELETE FROM customers WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
    }
  } catch (err) {
    console.warn('[pg-gate] cleanup failed (drop and recreate the disposable database):', (err as Error).message);
  }
});

describe('translated DDL on PostgreSQL', () => {
  it('created the additive columns the production deployment is missing', async () => {
    const customerColumns = await sql.columns('customers');
    for (const column of ['whatsapp_opt_in', 'whatsapp_opt_in_at', 'whatsapp_opt_in_source']) {
      expect(customerColumns, `missing customers.${column}`).toContain(column);
    }

    const distributionColumns = await sql.columns('vehicle_request_distributions');
    for (const column of [
      'skip_reason',
      'retry_count',
      'next_retry_at',
      'claimed_by',
      'claimed_at',
      'lease_expires_at',
    ]) {
      expect(distributionColumns, `missing vehicle_request_distributions.${column}`).toContain(column);
    }
  });

  it('is idempotent, including after data exists', async () => {
    // Running the real DDL a second time must be a no-op: every cold start
    // queues it again, and a migration must never drop data.
    await sql.exec(engineSql(sql.engine, CUSTOMER_DDL));
    await sql.exec(engineSql(sql.engine, BROKER_APPLICATION_DDL));
    await sql.exec(engineSql(sql.engine, VEHICLE_REQUEST_DDL));
    await sql.exec(engineSql(sql.engine, VEHICLE_REQUEST_DDL));

    const request = await vehicleRequests.get(requestId);
    expect(request).not.toBeNull();
    expect(request!.brokers).toContain(brokerId);
  });

  it('enforces the broker-role uniqueness in the database itself', async () => {
    const duplicate = await refusal(
      sql.run('INSERT INTO customer_roles (customer_id, role) VALUES (?,?)', [brokerId, 'BROKER'])
    );
    expect(duplicate.code).toBe('23505');
  });
});

describe('distribution queue on PostgreSQL', () => {
  it('creates one row per request+broker, idempotently', async () => {
    const again = await vehicleRequestDistributions.upsertPending(requestId, brokerId, 'gate-phone-number');
    expect(again.id).toBe(distributionId);

    const rows = await vehicleRequestDistributions.forRequest(requestId);
    expect(rows).toHaveLength(1);
  });

  it('claims a queued row exactly once under two concurrent workers', async () => {
    await sql.run(
      "UPDATE vehicle_request_distributions SET status='QUEUED', claimed_by=NULL, claimed_at=NULL, lease_expires_at=NULL WHERE id=?",
      [distributionId]
    );

    const [first, second] = await Promise.all([
      vehicleRequestDistributions.claim(distributionId, 'worker-a', 60_000),
      vehicleRequestDistributions.claim(distributionId, 'worker-b', 60_000),
    ]);

    expect([first, second].filter(Boolean)).toHaveLength(1);
    const row = await vehicleRequestDistributions.get(requestId, brokerId);
    expect(row!.status).toBe('PROCESSING');
    expect(['worker-a', 'worker-b']).toContain(row!.claimedBy);
  });

  it('leaves a live lease alone and recovers an expired one', async () => {
    await vehicleRequestDistributions.recoverStale();
    expect((await vehicleRequestDistributions.get(requestId, brokerId))!.status).toBe('PROCESSING');

    await sql.run('UPDATE vehicle_request_distributions SET lease_expires_at=? WHERE id=?', [
      new Date(Date.now() - 60_000).toISOString(),
      distributionId,
    ]);
    await vehicleRequestDistributions.recoverStale();

    const recovered = await vehicleRequestDistributions.get(requestId, brokerId);
    expect(recovered!.status).toBe('QUEUED');
    expect(recovered!.claimedBy).toBeNull();
    expect(recovered!.claimedAt).toBeNull();
    expect(recovered!.leaseExpiresAt).toBeNull();
  });

  it('enforces foreign keys', async () => {
    const orphan = await refusal(
      sql.run(
        'INSERT INTO vehicle_request_distributions (request_id, broker_customer_id, phone_number_id) VALUES (?,?,?)',
        [9_999_999, brokerId, 'gate-phone-number']
      )
    );
    expect(orphan.code).toBe('23503');
  });

  it('settles AMBIGUOUS only by an explicit decision or a real receipt', async () => {
    await sql.run("UPDATE vehicle_request_distributions SET status='AMBIGUOUS', wamid='gate-wamid-1' WHERE id=?", [
      distributionId,
    ]);

    const sent = await vehicleRequestDistributions.resolveAmbiguous(distributionId, 'sent');
    expect(sent!.status).toBe('SENT');
    expect(sent!.wamid).toBe('gate-wamid-1');

    // A second decision must not overwrite the settled row.
    expect(await vehicleRequestDistributions.resolveAmbiguous(distributionId, 'failed')).toBeNull();
    expect((await vehicleRequestDistributions.get(requestId, brokerId))!.status).toBe('SENT');

    // A delivery receipt is proof too, and settles an AMBIGUOUS row.
    await sql.run("UPDATE vehicle_request_distributions SET status='AMBIGUOUS', wamid='gate-wamid-2' WHERE id=?", [
      distributionId,
    ]);
    await vehicleRequestDistributions.markDelivered('gate-wamid-2');
    expect((await vehicleRequestDistributions.get(requestId, brokerId))!.status).toBe('DELIVERED');

    await vehicleRequestDistributions.markRead('gate-wamid-2');
    expect((await vehicleRequestDistributions.get(requestId, brokerId))!.status).toBe('READ');
  });

  it('rolls back a transaction completely', async () => {
    await expect(
      sql.tx(async () => {
        await customers.create({ name: 'Gate Rollback', phone: '+250700000903' }, 'gate');
        throw new Error('intentional rollback');
      })
    ).rejects.toThrow('intentional rollback');

    const gone = await sql.get<{ id: number }>("SELECT id FROM customers WHERE phone='+250700000903'");
    expect(gone).toBeUndefined();
  });
});


describe('manual WhatsApp send idempotency on PostgreSQL', () => {
  it('stores one accepted manual send for a repeated idempotency key', async () => {
    const input = { idempotencyKey: 'pg-manual-send-idempotency-0001', conversationId: 1, employeeId: null, phoneNumberId: 'pg-phone-number', recipientPhone: '250700000001', messageType: 'text', payload: { body: 'Hello' } };
    const first = await whatsappManualSends.createOrGet(input);
    const duplicate = await whatsappManualSends.createOrGet(input);
    expect(first.inserted).toBe(true);
    expect(duplicate.inserted).toBe(false);
    expect(duplicate.event.id).toBe(first.event.id);
    expect(await whatsappManualSends.markSent(first.event.id, input.idempotencyKey, 'wamid.pg-manual-1')).toBe(true);
    const after = await whatsappManualSends.createOrGet(input);
    expect(after.event.status).toBe('SENT');
    expect(after.event.wamid).toBe('wamid.pg-manual-1');
    await sql.run('DELETE FROM whatsapp_manual_sends WHERE id=?', [first.event.id]);
  });

  it('reconciles an ambiguous manual send from a real Meta WAMID receipt', async () => {
    const input = { idempotencyKey: 'pg-manual-send-reconcile-0001', conversationId: 1, employeeId: null, phoneNumberId: 'pg-phone-number', recipientPhone: '250700000001', messageType: 'text', payload: { body: 'Receipt recovery' } };
    const created = await whatsappManualSends.createOrGet(input);
    await whatsappManualSends.markAmbiguous(created.event.id, input.idempotencyKey, 'local persistence uncertain', 'wamid.pg-reconcile');
    const reconciled = await whatsappManualSends.reconcileByWamid('wamid.pg-reconcile', 'delivered');
    expect(reconciled?.status).toBe('SENT');
    expect(reconciled?.wamid).toBe('wamid.pg-reconcile');
    await sql.run('DELETE FROM whatsapp_manual_sends WHERE id=?', [created.event.id]);
  });

  it('recovers a killed manual-send handler to AMBIGUOUS without retrying it', async () => {
    const input = { idempotencyKey: 'pg-manual-send-stale-0001', conversationId: 1, employeeId: null, phoneNumberId: 'pg-phone-number', recipientPhone: '250700000001', messageType: 'text', payload: { body: 'Maybe sent' } };
    const created = await whatsappManualSends.createOrGet(input);
    const live = await whatsappManualSends.createOrGet({ ...input, idempotencyKey: 'pg-manual-send-live-0001' });
    const formatDbTime = (date: Date) => date.toISOString().replace('T', ' ').slice(0, 19);
    await sql.run('UPDATE whatsapp_manual_sends SET updated_at=? WHERE id=?', [formatDbTime(new Date(Date.now() - 300000)), created.event.id]);
    await sql.run('UPDATE whatsapp_manual_sends SET updated_at=? WHERE id=?', [formatDbTime(new Date(Date.now() - 60000)), live.event.id]);
    expect(await whatsappManualSends.recoverStale()).toBe(1);
    const ambiguous = await whatsappManualSends.listAmbiguous();
    expect(ambiguous.some((event) => event.id === created.event.id)).toBe(true);
    expect(ambiguous.some((event) => event.id === live.event.id)).toBe(false);
    await sql.run('DELETE FROM whatsapp_manual_sends WHERE id IN (?,?)', [created.event.id, live.event.id]);
  });
});

describe('durable webhook queue on PostgreSQL', () => {
  it('deduplicates event payloads and claims each queued event once', async () => {
    const first = await whatsappWebhookEvents.enqueue('pg-gate-event-digest', { entry: [] });
    webhookEventIds.push(first.event.id);
    const duplicate = await whatsappWebhookEvents.enqueue('pg-gate-event-digest', { entry: [] });
    expect(first.inserted).toBe(true);
    expect(duplicate.inserted).toBe(false);
    expect(duplicate.event.id).toBe(first.event.id);

    const [a, b] = await Promise.all([
      whatsappWebhookEvents.claim(first.event.id, 'pg-worker-a', 60000),
      whatsappWebhookEvents.claim(first.event.id, 'pg-worker-b', 60000),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });

  it('parks expired webhook workers as AMBIGUOUS and does not automatically requeue them', async () => {
    const queued = await whatsappWebhookEvents.enqueue('pg-gate-expired-event', { entry: [] });
    webhookEventIds.push(queued.event.id);
    expect(await whatsappWebhookEvents.claim(queued.event.id, 'pg-dead-worker', 60000)).toBe(true);
    await sql.run('UPDATE whatsapp_webhook_events SET lease_expires_at=? WHERE id=?', [new Date(Date.now() - 60000).toISOString(), queued.event.id]);
    expect(await whatsappWebhookEvents.recoverStale()).toBe(1);
    expect((await whatsappWebhookEvents.get(queued.event.id))?.status).toBe('AMBIGUOUS');
    expect((await whatsappWebhookEvents.queued()).map((event) => event.id)).not.toContain(queued.event.id);
    expect(await whatsappWebhookEvents.markReviewed(queued.event.id, 'PG gate manual review')).toBe(true);
  });
});

describe('concurrent cold start on PostgreSQL', () => {
  it('serializes two initializations racing to create the same table', async () => {
    // Two independent drivers stand in for two application instances booting
    // at the same moment. Both run the same DDL. Without serialization,
    // PostgreSQL raises 23505 on pg_class_relname_nsp_index for one of them;
    // the transaction-scoped advisory lock makes the second wait instead.
    const a = new PgDriver(TARGET);
    const b = new PgDriver(TARGET);
    const ddl = 'CREATE TABLE IF NOT EXISTS race_gate_probe (id SERIAL PRIMARY KEY, note TEXT)';
    try {
      a.addInit(() => a.exec(ddl));
      b.addInit(() => b.exec(ddl));
      await Promise.all([a.all('SELECT 1'), b.all('SELECT 1')]);
      const row = await sql.get<{ n: number }>(
        "SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema='public' AND table_name='race_gate_probe'"
      );
      expect(row?.n).toBe(1);
    } finally {
      await sql.run('DROP TABLE IF EXISTS race_gate_probe').catch(() => undefined);
      await Promise.all([a.close(), b.close()]);
    }
  });
});
