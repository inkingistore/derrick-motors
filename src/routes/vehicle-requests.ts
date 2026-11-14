import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireAdmin } from '../middleware/require-admin';
import { vehicleRequests } from '../db/vehicle-requests';
import { vehicleRequestDistributions } from '../db/vehicle-request-distributions';
import { customerRoles } from '../db/customer-roles';
import { employees } from '../db/employees';
import { sql } from '../db/connection';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';
import * as whatsappService from '../services/whatsapp';
import { checkBrokerDistribution, composeRequestMessage, processVehicleRequestDistributions } from '../services/vehicle-request-distribution';

export const vehicleRequestsRouter = Router();

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try { await fn(req, res); } catch (err) { next(err); }
  };
}

/**
 * A request may only reference a sending number that Meta has verified and that
 * is connected. Checked on create and update so an unverified number cannot be
 * stored and later picked up by a distribution path.
 */
async function sendingNumberIsVerified(value: unknown): Promise<boolean> {
  if (value === undefined || value === null || value === '') return true;
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  const number = await employeeWhatsAppNumbers.get(id);
  return Boolean(number && number.connectionStatus === 'connected' && number.verificationStatus === 'verified');
}

vehicleRequestsRouter.get('/brokers', requireAdmin, handle(async (_req, res) => {
  const rows = await sql.all<any>(`SELECT ba.id, ba.customer_id, ba.full_name, ba.phone, ba.location, ba.vehicle_categories, ba.vehicle_brands, ba.alternative_phone, ba.status
    FROM broker_applications ba WHERE ba.status='APPROVED' ORDER BY ba.full_name`);
  res.json({ brokers: rows });
}));

vehicleRequestsRouter.get('/ambiguous', requireAdmin, handle(async (_req, res) => {
  const rows = await sql.all<any>(`SELECT d.*, r.public_id AS request_public_id, r.make, r.model, r.status AS request_status,
      c.name AS broker_name, c.phone AS broker_phone, c.whatsapp AS broker_whatsapp
    FROM vehicle_request_distributions d
    JOIN vehicle_requests r ON r.id = d.request_id
    LEFT JOIN customers c ON c.id = d.broker_customer_id
    WHERE d.status = 'AMBIGUOUS'
    ORDER BY d.id DESC`);
  res.json({ distributions: rows });
}));

// Explicit admin resolution of an AMBIGUOUS delivery. Never resends: 'sent'
// confirms the message went out (the row is exempt from future sends),
// 'failed' confirms it did not (only the explicit retry-failed action may
// retry it). Rows that are no longer AMBIGUOUS are rejected with 409.
vehicleRequestsRouter.post('/ambiguous/:id/resolve', requireAdmin, handle(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return void res.status(400).json({ error: 'Invalid id' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const outcome = String(body.outcome || '').trim().toLowerCase();
  if (outcome !== 'sent' && outcome !== 'failed') return void res.status(400).json({ error: "outcome must be 'sent' or 'failed'" });
  const wamid = typeof body.wamid === 'string' && body.wamid.trim() ? body.wamid.trim().slice(0, 128) : null;
  const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 500) : null;
  const resolved = await vehicleRequestDistributions.resolveAmbiguous(id, outcome, { wamid, note });
  if (!resolved) return void res.status(409).json({ error: 'Distribution is not AMBIGUOUS (already resolved, sent, or reconciled by Meta)' });
  res.json({ ok: true, distribution: resolved });
}));

vehicleRequestsRouter.get('/', requireAdmin, handle(async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  res.json({ requests: await vehicleRequests.list({ status, search }) });
}));

vehicleRequestsRouter.post('/', requireAdmin, handle(async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (!body.make || !body.model) return void res.status(400).json({ error: 'make and model are required' });
  if (!(await sendingNumberIsVerified(body.whatsappNumberId))) {
    return void res.status(400).json({ error: 'The selected WhatsApp number must be verified with Meta and connected' });
  }
  const session = (req as any).session || {};
  const created = await vehicleRequests.create(body, session.isAdmin ? 'admin' : `employee:${session.employeeId}`);
  if (Array.isArray(body.brokerIds)) {
    const brokerIds = body.brokerIds.map((x) => Number(x)).filter((x) => Number.isSafeInteger(x) && x > 0);
    const eligible: number[] = [];
    for (const brokerId of brokerIds) {
      if (await customerRoles.hasRole(brokerId, 'BROKER')) eligible.push(brokerId);
    }
    await vehicleRequests.setBrokers(created!.id, eligible);
  }
  res.status(201).json({ request: await vehicleRequests.get(created!.id) });
}));

vehicleRequestsRouter.get('/:id', requireAdmin, handle(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return void res.status(400).json({ error: 'Invalid id' });
  const requestRecord = await vehicleRequests.get(id);
  if (!requestRecord) return void res.status(404).json({ error: 'Vehicle request not found' });
  const brokers = [];
  for (const brokerId of requestRecord.brokers) {
    const roles = await customerRoles.listForCustomer(brokerId);
    brokers.push({ customerId: brokerId, roles });
  }
  res.json({ request: requestRecord, brokers });
}));

vehicleRequestsRouter.put('/:id', requireAdmin, handle(async (req, res) => {
  const id = Number(req.params.id);
  const existing = await vehicleRequests.get(id);
  if (!existing) return void res.status(404).json({ error: 'Vehicle request not found' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (!(await sendingNumberIsVerified(body.whatsappNumberId))) {
    return void res.status(400).json({ error: 'The selected WhatsApp number must be verified with Meta and connected' });
  }
  const updated = await vehicleRequests.update(id, body);
  res.json({ request: updated });
}));

vehicleRequestsRouter.post('/:id/brokers', requireAdmin, handle(async (req, res) => {
  const id = Number(req.params.id);
  const existing = await vehicleRequests.get(id);
  if (!existing) return void res.status(404).json({ error: 'Vehicle request not found' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const brokerIds = Array.isArray(body.brokerIds) ? body.brokerIds.map((x) => Number(x)).filter((x) => Number.isSafeInteger(x) && x > 0) : [];
  // Only approved brokers.
  const eligible: number[] = [];
  for (const brokerId of brokerIds) {
    if (await customerRoles.hasRole(brokerId, 'BROKER')) eligible.push(brokerId);
  }
  const updated = await vehicleRequests.setBrokers(id, eligible);
  res.json({ request: updated, eligibleBrokerIds: eligible });
}));

vehicleRequestsRouter.get('/:id/distributions', requireAdmin, handle(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return void res.status(400).json({ error: 'Invalid id' });
  const existing = await vehicleRequests.get(id);
  if (!existing) return void res.status(404).json({ error: 'Vehicle request not found' });
  res.json({ distributions: await vehicleRequestDistributions.forRequest(id) });
}));

vehicleRequestsRouter.post('/:id/send', requireAdmin, handle(async (req, res) => {
  const id = Number(req.params.id);
  const existing = await vehicleRequests.get(id);
  if (!existing) return void res.status(404).json({ error: 'Vehicle request not found' });
  if (existing.status !== 'OPEN') return void res.status(409).json({ error: 'Only OPEN requests can be distributed' });
  if (!existing.whatsappNumberId) return void res.status(400).json({ error: 'Select a WhatsApp sending number first' });
  if (!existing.brokers.length) return void res.status(400).json({ error: 'Select at least one approved broker' });

  const number = await employeeWhatsAppNumbers.get(existing.whatsappNumberId);
  if (!number || number.connectionStatus !== 'connected' || number.verificationStatus !== 'verified') return void res.status(400).json({ error: 'The selected WhatsApp number must be verified with Meta and connected' });

  const body = (req.body ?? {}) as Record<string, unknown>;
  if (body.confirm !== true) return void res.status(400).json({ error: 'confirm=true is required before sending' });

  const results: Array<{ brokerCustomerId: number; status: string; error?: string }> = [];

  for (const brokerId of existing.brokers) {
    const dist = await vehicleRequestDistributions.upsertPending(id, brokerId, number.phoneNumberId);
    if (dist.status === 'SENT' || dist.status === 'DELIVERED' || dist.status === 'READ') {
      results.push({ brokerCustomerId: brokerId, status: dist.status });
      continue;
    }
    // AMBIGUOUS is never resent: it requires explicit reconciliation.
    if (dist.status === 'AMBIGUOUS') {
      results.push({ brokerCustomerId: brokerId, status: 'AMBIGUOUS' });
      continue;
    }
    const check = await checkBrokerDistribution(existing, brokerId);
    if (check.status === 'FAILED') {
      await vehicleRequestDistributions.markFailed(dist.id, check.reason!);
      results.push({ brokerCustomerId: brokerId, status: 'FAILED', error: check.label });
      continue;
    }
    if (check.status === 'SKIPPED') {
      await vehicleRequestDistributions.markSkipped(dist.id, check.reason!);
      results.push({ brokerCustomerId: brokerId, status: 'SKIPPED', error: check.label });
      continue;
    }
    const queued = await sql.run(
      "UPDATE vehicle_request_distributions SET status='QUEUED', phone_number_id=?, error_message=NULL, skip_reason=NULL WHERE id=? AND status IN ('PENDING','FAILED','SKIPPED')",
      [number.phoneNumberId, dist.id],
    );
    results.push({ brokerCustomerId: brokerId, status: queued.changes > 0 ? 'QUEUED' : dist.status });
  }

  // Durable in-request processing: completes before the response returns, so no
  // work is left dangling after the HTTP response on Vercel.
  await processVehicleRequestDistributions(id);

  // Refresh statuses so the response reflects the actual outcome of processing
  // (a row queued above may have become SENT/FAILED/SKIPPED) instead of the
  // pre-processing state.
  const finalDists = await vehicleRequestDistributions.forRequest(id);
  for (const r of results) {
    const row = finalDists.find((d) => d.brokerCustomerId === r.brokerCustomerId);
    if (row) r.status = row.status;
  }

  res.status(201).json({ ok: true, queued: results.filter((r) => r.status === 'QUEUED').length, results });
}));

vehicleRequestsRouter.post('/:id/retry-failed', requireAdmin, handle(async (req, res) => {
  const id = Number(req.params.id);
  const existing = await vehicleRequests.get(id);
  if (!existing) return void res.status(404).json({ error: 'Vehicle request not found' });
  if (existing.status !== 'OPEN') return void res.status(409).json({ error: 'Only OPEN requests can be retried' });
  if (!existing.whatsappNumberId) return void res.status(400).json({ error: 'No WhatsApp sending number' });
  const number = await employeeWhatsAppNumbers.get(existing.whatsappNumberId);
  if (!number || number.connectionStatus !== 'connected' || number.verificationStatus !== 'verified') return void res.status(400).json({ error: 'Selected WhatsApp number must be verified with Meta and connected' });

  const failed = (await vehicleRequestDistributions.forRequest(id)).filter((d) => d.status === 'FAILED');
  const results: Array<{ brokerCustomerId: number; status: string; error?: string }> = [];
  for (const dist of failed) {
    const check = await checkBrokerDistribution(existing, dist.brokerCustomerId);
    if (check.status === 'FAILED') {
      await vehicleRequestDistributions.markFailed(dist.id, check.reason!);
      results.push({ brokerCustomerId: dist.brokerCustomerId, status: 'FAILED', error: check.label });
      continue;
    }
    if (check.status === 'SKIPPED') {
      await vehicleRequestDistributions.markSkipped(dist.id, check.reason!);
      results.push({ brokerCustomerId: dist.brokerCustomerId, status: 'SKIPPED', error: check.label });
      continue;
    }
    const queued = await sql.run("UPDATE vehicle_request_distributions SET status='QUEUED', error_message=NULL, skip_reason=NULL WHERE id=? AND status='FAILED'", [dist.id]);
    if (queued.changes > 0) results.push({ brokerCustomerId: dist.brokerCustomerId, status: 'QUEUED' });
    else results.push({ brokerCustomerId: dist.brokerCustomerId, status: dist.status });
  }

  await processVehicleRequestDistributions(id);

  const distributions = await vehicleRequestDistributions.forRequest(id);
  for (const d of distributions) {
    if (failed.some((f) => f.id === d.id)) {
      results.push({ brokerCustomerId: d.brokerCustomerId, status: d.status });
    }
  }
  // Report final statuses for the retried rows.
  const finalResults = failed.map((f) => {
    const row = distributions.find((d) => d.id === f.id);
    return { brokerCustomerId: f.brokerCustomerId, status: row?.status ?? 'FAILED' };
  });
  res.json({ ok: true, results: finalResults });
}));

vehicleRequestsRouter.patch('/:id/status', requireAdmin, handle(async (req, res) => {
  const id = Number(req.params.id);
  const existing = await vehicleRequests.get(id);
  if (!existing) return void res.status(404).json({ error: 'Vehicle request not found' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const status = String(body.status || '').trim().toUpperCase();
  const allowed = new Set(['DRAFT', 'OPEN', 'PAUSED', 'FULFILLED', 'CANCELLED']);
  if (!allowed.has(status)) return void res.status(400).json({ error: 'Invalid status' });
  const updated = await vehicleRequests.setStatus(id, status);
  res.json({ request: updated });
}));
