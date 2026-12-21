// Shared distribution pipeline for vehicle requests.
//
// The send endpoint (`POST /api/vehicle-requests/:id/send`) and the recovery
// cron (`/api/cron/whatsapp-distribution`) must apply exactly the same rules:
// opt-in consent, the 24-hour service window, approved templates outside it,
// and the atomic claim machinery that prevents double sends. This module is
// the single home for those rules so neither path can drift from the other.

import { sql } from '../db/connection';
import { vehicleRequests, type VehicleRequest } from '../db/vehicle-requests';
import { vehicleRequestDistributions, type VehicleRequestDistribution } from '../db/vehicle-request-distributions';
import { employeeWhatsAppNumbers } from '../db/employee-whatsapp-numbers';
import { sendOutbound } from './whatsapp-outbound';
import { WhatsAppDeliveryOutcomeUnknownError } from './whatsapp';
import { whatsappPhoneVariants, compactPhoneSql } from '../lib/whatsapp-phone';
import { isWithinWindow } from '../lib/database-time';

/** The broker-facing message for a request (identical on both send paths). */
export function composeRequestMessage(request: VehicleRequest): string {
  return `Derrick Motors vehicle request ${request.publicId}: ${request.make} ${request.model}. Budget ${request.budgetRwf ?? 'not set'} ${request.currency}. Location ${request.preferredLocation || 'not specified'}. Reply with your offer.`;
}

export interface BrokerDistributionCheck {
  status: 'READY' | 'FAILED' | 'SKIPPED';
  /** Full reason stored on the distribution row. */
  reason?: string;
  /** Short label reported back to the caller. */
  label?: string;
  phone?: string;
}

/**
 * Consent + phone + 24-hour-window rules for one broker.
 *
 * Shared by the send endpoint and the recovery cron so the same broker is
 * judged identically no matter which path queues or resumes the work. Never
 * falls back to free-form text outside the 24-hour window: without an
 * approved template the broker is skipped.
 */
export async function checkBrokerDistribution(request: VehicleRequest, brokerCustomerId: number): Promise<BrokerDistributionCheck> {
  const customer = await sql.get<{ phone: string | null; whatsapp: string | null; whatsapp_opt_in: number | null; whatsapp_opt_out_at: string | null }>('SELECT phone, whatsapp, whatsapp_opt_in, whatsapp_opt_out_at FROM customers WHERE id=?', [brokerCustomerId]);
  const phone = (customer?.whatsapp || customer?.phone || '').trim();
  if (!phone) return { status: 'FAILED', reason: 'Broker has no phone number', label: 'No phone number' };
  if (!customer?.whatsapp_opt_in || customer?.whatsapp_opt_out_at) {
    return { status: 'SKIPPED', reason: 'Broker has not opted in to WhatsApp messages', label: 'No WhatsApp opt-in' };
  }

  // 24-hour service window: allow free-form text only when the broker has
  // messaged us within the last 24 hours. Otherwise require an approved
  // template; never silently fall back to free-form text.
  const selectedNumber = request.whatsappNumberId ? await employeeWhatsAppNumbers.get(request.whatsappNumberId) : null;
  const phoneVariants = whatsappPhoneVariants(phone);
  const lastInbound = phoneVariants.length && selectedNumber?.phoneNumberId
    ? await sql.get<{ created_at: string }>(`SELECT created_at FROM whatsapp_messages WHERE ${compactPhoneSql()} IN (${phoneVariants.map(() => '?').join(',')}) AND phone_number_id=? AND direction='inbound' ORDER BY created_at DESC LIMIT 1`, [...phoneVariants, selectedNumber.phoneNumberId])
    : null;
  const windowOpen = isWithinWindow(lastInbound?.created_at, 24 * 60 * 60 * 1000);
  if (!windowOpen) {
    if (!request.whatsappTemplateName) {
      return { status: 'SKIPPED', reason: 'No approved WhatsApp template available outside the 24-hour window', label: 'No approved template' };
    }
    const template = await sql.get<{ status: string }>('SELECT status FROM whatsapp_templates WHERE name=? AND language=?', [request.whatsappTemplateName, request.whatsappTemplateLanguage || 'en']);
    if (!template || template.status !== 'APPROVED') {
      return { status: 'SKIPPED', reason: 'No approved WhatsApp template is available', label: 'No approved template' };
    }
  }
  return { status: 'READY', phone };
}

/**
 * Sends one claimed distribution row.
 *
 * The row is marked AMBIGUOUS before the network call so a crash between
 * that call and Meta's response can never be mistaken for "not sent" — an
 * AMBIGUOUS row is only ever resolved by an explicit admin decision or a
 * Meta delivery receipt, never resent automatically. Only a definitive Meta
 * 429 rejection is retried with bounded exponential backoff.
 */
async function sendClaimed(dist: VehicleRequestDistribution, workerId: string, phone: string, phoneNumberId: string, request: VehicleRequest): Promise<'SENT' | 'REQUEUED' | 'FAILED' | 'AMBIGUOUS' | 'SKIPPED'> {
  // Re-read the request, number and consent after claiming. The request may have
  // been cancelled, the sender disconnected, or the broker may have opted out
  // while this row was waiting in the queue.
  const activeRequest = await vehicleRequests.get(request.id);
  if (!activeRequest || activeRequest.status !== 'OPEN') {
    await vehicleRequestDistributions.markSkipped(dist.id, 'Vehicle request is no longer open');
    return 'SKIPPED';
  }
  const activeNumber = activeRequest.whatsappNumberId ? await employeeWhatsAppNumbers.get(activeRequest.whatsappNumberId) : null;
  if (!activeNumber || activeNumber.connectionStatus !== 'connected' || activeNumber.verificationStatus !== 'verified' || activeNumber.phoneNumberId !== phoneNumberId) {
    await vehicleRequestDistributions.markSkipped(dist.id, 'Selected WhatsApp sending number is no longer connected or selected');
    return 'SKIPPED';
  }
  const finalCheck = await checkBrokerDistribution(activeRequest, dist.brokerCustomerId);
  if (finalCheck.status === 'SKIPPED') {
    await vehicleRequestDistributions.markSkipped(dist.id, finalCheck.reason || 'Broker is no longer eligible');
    return 'SKIPPED';
  }
  if (finalCheck.status === 'FAILED') {
    await vehicleRequestDistributions.markFailed(dist.id, finalCheck.reason || 'Broker is no longer eligible');
    return 'FAILED';
  }
  phone = finalCheck.phone || phone;
  request = activeRequest;

  // Decide the delivery shape up front: free-form text only inside the 24-hour
  // window; an approved template outside it. Never fall back to free-form text.
  const phoneVariants = whatsappPhoneVariants(phone);
  const lastInbound = phoneVariants.length
    ? await sql.get<{ created_at: string }>(`SELECT created_at FROM whatsapp_messages WHERE ${compactPhoneSql()} IN (${phoneVariants.map(() => '?').join(',')}) AND phone_number_id=? AND direction='inbound' ORDER BY created_at DESC LIMIT 1`, [...phoneVariants, phoneNumberId])
    : null;
  const windowOpen = isWithinWindow(lastInbound?.created_at, 24 * 60 * 60 * 1000);
  const useTemplate = !windowOpen;
  if (useTemplate && !request.whatsappTemplateName) {
    await vehicleRequestDistributions.markFailed(dist.id, 'No approved WhatsApp template available outside the 24-hour window');
    return 'FAILED';
  }

  // Persist the conservative state BEFORE making the external request. If the
  // process dies at any point after this write, recovery must not resend it.
  const armed = await sql.run("UPDATE vehicle_request_distributions SET status='AMBIGUOUS', claimed_by=?, claimed_at=?, error_message=NULL WHERE id=? AND status='PROCESSING' AND claimed_by=?", [workerId, new Date().toISOString(), dist.id, workerId]);
  if (armed.changes <= 0) return 'AMBIGUOUS';

  let outbound: Awaited<ReturnType<typeof sendOutbound>> | null = null;
  try {
    if (useTemplate) {
      const params = (request.whatsappTemplateParameters || []).map((p) => String(p));
      const components = params.length ? [{ type: 'body', parameters: params.map((p) => ({ type: 'text', text: String(p) })) }] : undefined;
      const template: Record<string, unknown> = { name: String(request.whatsappTemplateName || '').trim(), language: { code: String(request.whatsappTemplateLanguage || 'en').trim() || 'en' } };
      if (components) template.components = components;
      outbound = await sendOutbound({
        idempotencyKey: `vehicle-request-distribution:${dist.id}:template:attempt:${dist.retryCount || 0}`,
        sourceKind: 'vehicle_distribution_template',
        sourceRef: String(dist.id),
        conversationId: null,
        phoneNumberId,
        employeeId: null,
        toPhone: phone,
        kind: 'template',
        payload: { type: 'template', template },
      });
    } else if (windowOpen) {
      outbound = await sendOutbound({
        idempotencyKey: `vehicle-request-distribution:${dist.id}:text:attempt:${dist.retryCount || 0}`,
        sourceKind: 'vehicle_distribution_text',
        sourceRef: String(dist.id),
        conversationId: null,
        phoneNumberId,
        employeeId: null,
        toPhone: phone,
        kind: 'text',
        payload: { type: 'text', text: { body: composeRequestMessage(request), preview_url: false } },
      });
    }
  } catch (err) {
    const msg = (err as Error)?.message || 'Unknown WhatsApp send error';
    // Definite pre-handoff failures are surfaced by sendOutbound as thrown errors.
    // Keep existing distribution state conservative for 429 retries only when clearly pre-handoff+retryable.
    const status = Number((err as any)?.status || 0);
    const retryable = Boolean((err as any)?.retryable);
    if (retryable && status === 429) {
      const retryCount = (dist.retryCount || 0) + 1;
      if (retryCount <= 3) {
        const delay = Math.min(30000, 1000 * Math.pow(2, retryCount));
        await sql.run("UPDATE vehicle_request_distributions SET status='QUEUED', retry_count=?, next_retry_at=?, error_message=?, claimed_by=NULL, claimed_at=NULL, lease_expires_at=NULL WHERE id=? AND status='AMBIGUOUS' AND claimed_by=?", [retryCount, new Date(Date.now() + delay).toISOString(), msg, dist.id, workerId]);
        return 'REQUEUED';
      }
    }
    if ((err as any)?.preHandoff) {
      await vehicleRequestDistributions.markFailed(dist.id, msg);
      return 'FAILED';
    }
    const detail = err instanceof WhatsAppDeliveryOutcomeUnknownError ? msg : `Unclassified send error; delivery outcome conservatively unknown: ${msg}`;
    await sql.run("UPDATE vehicle_request_distributions SET error_message=? WHERE id=? AND status='AMBIGUOUS' AND claimed_by=?", [detail, dist.id, workerId]);
    return 'AMBIGUOUS';
  }

  if (!outbound) {
    await sql.run("UPDATE vehicle_request_distributions SET error_message=? WHERE id=? AND status='AMBIGUOUS' AND claimed_by=?", ['No outbound send was attempted', dist.id, workerId]);
    return 'AMBIGUOUS';
  }
  if (outbound.ambiguous || !outbound.sent) {
    const msg = outbound.errorMessage || outbound.intent.lastErrorCode || 'WhatsApp send outcome is ambiguous; manual review required';
    await sql.run("UPDATE vehicle_request_distributions SET error_message=? WHERE id=? AND status='AMBIGUOUS' AND claimed_by=?", [msg, dist.id, workerId]);
    return 'AMBIGUOUS';
  }

  const wamid = outbound.intent.providerMessageId ? String(outbound.intent.providerMessageId) : '';
  if (!wamid) {
    const msg = 'Meta response did not include a message ID; delivery outcome is unknown';
    await sql.run("UPDATE vehicle_request_distributions SET error_message=? WHERE id=? AND status='AMBIGUOUS' AND claimed_by=?", [msg, dist.id, workerId]);
    return 'AMBIGUOUS';
  }

  // Once Meta has returned a message ID, a local persistence failure must
  // also remain AMBIGUOUS. Never requeue a message known to have been accepted.
  try {
    const changed = await vehicleRequestDistributions.markSent(dist.id, wamid, workerId);
    if (changed <= 0) throw new Error('Distribution row was not updated to SENT');
    return 'SENT';
  } catch (err) {
    const msg = `Meta accepted message ${wamid}, but local status persistence failed: ${(err as Error)?.message || 'unknown database error'}`;
    await sql.run("UPDATE vehicle_request_distributions SET error_message=? WHERE id=? AND status='AMBIGUOUS' AND claimed_by=?", [msg, dist.id, workerId]).catch(() => {});
    return 'AMBIGUOUS';
  }
}

/**
 * Processes the queue for one request right after the send endpoint queued
 * it. Claims rows atomically so a concurrent cron (or a second request
 * handler) can never double-send the same row.
 */
export async function processVehicleRequestDistributions(requestId: number): Promise<void> {
  await vehicleRequestDistributions.recoverStale();
  const request = await vehicleRequests.get(requestId);
  if (!request || request.status !== 'OPEN') return;
  if (!request.whatsappNumberId) return;
  const number = await employeeWhatsAppNumbers.get(request.whatsappNumberId);
  if (!number || number.connectionStatus !== 'connected' || number.verificationStatus !== 'verified') return;

  const workerId = `worker-${process.pid}-${Date.now()}`;
  const queued = (await vehicleRequestDistributions.forRequest(requestId)).filter((d) => d.status === 'QUEUED');
  for (const dist of queued) {
    // Only explicitly queued rows are processed here. FAILED rows must first be
    // moved to QUEUED by the owner retry action; AMBIGUOUS is never processed.
    const check = await checkBrokerDistribution(request, dist.brokerCustomerId);
    if (check.status === 'FAILED') {
      await vehicleRequestDistributions.markFailed(dist.id, check.reason!);
      continue;
    }
    if (check.status === 'SKIPPED') {
      await vehicleRequestDistributions.markSkipped(dist.id, check.reason!);
      continue;
    }
    const claimed = await vehicleRequestDistributions.claim(dist.id, workerId, 60000);
    if (!claimed) continue;
    const customer = await sql.get<{ phone: string | null; whatsapp: string | null }>('SELECT phone, whatsapp FROM customers WHERE id=?', [dist.brokerCustomerId]);
    const phone = (customer?.whatsapp || customer?.phone || '').trim();
    if (!phone) {
      await vehicleRequestDistributions.markFailed(dist.id, 'Broker has no phone number');
      await vehicleRequestDistributions.releaseClaim(dist.id, workerId);
      continue;
    }
    await sendClaimed(dist, workerId, phone, number.phoneNumberId, request);
    await vehicleRequestDistributions.releaseClaim(dist.id, workerId);
  }
}

export interface DistributionRecoverySummary {
  /** QUEUED rows evaluated by this run. */
  considered: number;
  sent: number;
  skipped: number;
  failed: number;
  /** Rows put back in the queue by the retry backoff. */
  requeued: number;
  ambiguous: number;
}

/**
 * Cron-side recovery of the distribution queue.
 *
 * Requeues expired PROCESSING leases, then re-applies the full consent +
 * window + template rules to every QUEUED row before claiming and sending it
 * through the same `sendClaimed` machinery as the send endpoint — the cron
 * can never bypass policy or double-send. AMBIGUOUS rows are deliberately
 * never touched: whether their message went out is unknown, so only an
 * explicit admin resolution (or a Meta delivery receipt) may move them.
 */
export async function runDistributionRecovery(trigger: string = 'cron'): Promise<DistributionRecoverySummary> {
  await vehicleRequestDistributions.recoverStale();
  const workerId = `${trigger}-${process.pid}-${Date.now()}`;
  const queued = await vehicleRequestDistributions.queued();
  const summary: DistributionRecoverySummary = { considered: queued.length, sent: 0, skipped: 0, failed: 0, requeued: 0, ambiguous: 0 };

  for (const dist of queued) {
    // Respect the retry backoff: a row scheduled for later stays queued.
    if (dist.nextRetryAt && new Date(dist.nextRetryAt).getTime() > Date.now()) continue;

    const request = await vehicleRequests.get(dist.requestId);
    if (!request || request.status !== 'OPEN') {
      await vehicleRequestDistributions.markSkipped(dist.id, 'Request is no longer OPEN');
      summary.skipped++;
      continue;
    }
    if (!request.brokers.includes(dist.brokerCustomerId)) {
      await vehicleRequestDistributions.markSkipped(dist.id, 'Broker is no longer attached to this request');
      summary.skipped++;
      continue;
    }
    if (!request.whatsappNumberId) {
      await vehicleRequestDistributions.markFailed(dist.id, 'No WhatsApp sending number selected');
      summary.failed++;
      continue;
    }
    const number = await employeeWhatsAppNumbers.get(request.whatsappNumberId);
    if (!number || number.connectionStatus !== 'connected' || number.verificationStatus !== 'verified') {
      await vehicleRequestDistributions.markFailed(dist.id, 'Selected WhatsApp number is not connected');
      summary.failed++;
      continue;
    }

    // Consent, the 24-hour window or template approval may have changed
    // since the row was queued — re-run the same rules before sending.
    const check = await checkBrokerDistribution(request, dist.brokerCustomerId);
    if (check.status === 'FAILED') {
      await vehicleRequestDistributions.markFailed(dist.id, check.reason!);
      summary.failed++;
      continue;
    }
    if (check.status === 'SKIPPED') {
      await vehicleRequestDistributions.markSkipped(dist.id, check.reason!);
      summary.skipped++;
      continue;
    }

    const claimed = await vehicleRequestDistributions.claim(dist.id, workerId, 60000);
    if (!claimed) continue; // another worker owns this row right now
    const outcome = await sendClaimed(dist, workerId, check.phone!, number.phoneNumberId, request);
    await vehicleRequestDistributions.releaseClaim(dist.id, workerId);
    summary[outcome === 'SENT' ? 'sent' : outcome === 'REQUEUED' ? 'requeued' : outcome === 'AMBIGUOUS' ? 'ambiguous' : outcome === 'SKIPPED' ? 'skipped' : 'failed']++;
  }
  return summary;
}
