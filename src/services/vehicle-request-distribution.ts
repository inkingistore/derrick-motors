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
import * as whatsappService from './whatsapp';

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
  const lastInbound = await sql.get<{ created_at: string }>('SELECT created_at FROM whatsapp_messages WHERE (phone=? OR phone=?) AND direction=\'inbound\' ORDER BY created_at DESC LIMIT 1', [phone, phone]);
  const windowOpen = lastInbound?.created_at ? (Date.now() - new Date(lastInbound.created_at).getTime()) <= 24 * 60 * 60 * 1000 : false;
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
 * Meta delivery receipt, never resent automatically. Retryable failures go
 * back to QUEUED with exponential backoff (capped, max 3 retries).
 */
async function sendClaimed(dist: VehicleRequestDistribution, workerId: string, phone: string, phoneNumberId: string, request: VehicleRequest): Promise<'SENT' | 'REQUEUED' | 'FAILED'> {
  // Decide the delivery shape up front: free-form text only inside the 24-hour
  // window; an approved template outside it. Never fall back to free-form text.
  const lastInbound = await sql.get<{ created_at: string }>("SELECT created_at FROM whatsapp_messages WHERE phone=? AND direction='inbound' ORDER BY created_at DESC LIMIT 1", [phone]);
  const windowOpen = lastInbound?.created_at ? (Date.now() - new Date(lastInbound.created_at).getTime()) <= 24 * 60 * 60 * 1000 : false;
  const useTemplate = !windowOpen && !!request.whatsappTemplateName;

  try {
    await sql.run("UPDATE vehicle_request_distributions SET status='AMBIGUOUS', claimed_by=?, claimed_at=? WHERE id=? AND claimed_by=?", [workerId, new Date().toISOString(), dist.id, workerId]);
    const sent = useTemplate
      ? await whatsappService.sendTemplate(phone, request.whatsappTemplateName!, request.whatsappTemplateLanguage || 'en', request.whatsappTemplateParameters || [], phoneNumberId)
      : (windowOpen ? await whatsappService.sendText(phone, composeRequestMessage(request), phoneNumberId) : (function(){ throw new Error('No approved WhatsApp template available outside the 24-hour window'); })());
    const sentMessage = sent && Array.isArray(sent.messages) ? sent.messages[0] : null;
    await vehicleRequestDistributions.markSent(dist.id, sentMessage?.id ? String(sentMessage.id) : null);
    return 'SENT';
  } catch (err) {
    const msg = (err as Error).message;
    const retryable = /timeout|429|5\d\d|network|fetch/i.test(msg);
    const retryCount = (dist.retryCount || 0) + 1;
    if (retryable && retryCount <= 3) {
      const delay = Math.min(30000, 1000 * Math.pow(2, retryCount));
      await sql.run('UPDATE vehicle_request_distributions SET status=?, retry_count=?, next_retry_at=?, claimed_by=NULL, claimed_at=NULL, lease_expires_at=NULL WHERE id=? AND claimed_by=?', ['QUEUED', retryCount, new Date(Date.now() + delay).toISOString(), dist.id, workerId]);
      return 'REQUEUED';
    }
    await vehicleRequestDistributions.markFailed(dist.id, msg);
    return 'FAILED';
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
  if (!number || number.connectionStatus !== 'connected') return;

  const workerId = `worker-${process.pid}-${Date.now()}`;
  const queued = (await vehicleRequestDistributions.forRequest(requestId)).filter((d) => d.status === 'QUEUED' || d.status === 'FAILED');
  for (const dist of queued) {
    // AMBIGUOUS is never processed here (filtered above); FAILED retries go
    // through the same consent/eligibility/window/template checks.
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
  const summary: DistributionRecoverySummary = { considered: queued.length, sent: 0, skipped: 0, failed: 0, requeued: 0 };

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
    if (!number || number.connectionStatus !== 'connected') {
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
    summary[outcome === 'SENT' ? 'sent' : outcome === 'REQUEUED' ? 'requeued' : 'failed']++;
  }
  return summary;
}
