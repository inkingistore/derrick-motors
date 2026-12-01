import { whatsappInboxEvents } from '../db/whatsapp-inbox-events';

/**
 * Publishes one Inbox change to the durable cross-instance feed.
 *
 * This deliberately does not keep in-process clients: on serverless hosting the
 * webhook and the SSE stream normally run in different instances, so an
 * in-memory registry would silently drop most events. The SSE route tails the
 * `whatsapp_inbox_events` table instead.
 *
 * A feed write must never fail the business operation that produced it, so the
 * helper logs and returns 0 instead of throwing.
 */
export async function publishWhatsAppInboxEvent(payload: Record<string, unknown> = {}): Promise<number> {
  const type = String(payload.type || 'whatsapp:update');
  const reason = payload.reason === undefined || payload.reason === null ? null : String(payload.reason);
  const conversationId = payload.conversationId === undefined || payload.conversationId === null
    ? null
    : Number(payload.conversationId);
  try {
    return await whatsappInboxEvents.append({
      type,
      reason,
      conversationId: Number.isSafeInteger(conversationId) && (conversationId as number) > 0 ? conversationId : null,
      payload: { ...payload, at: Date.now() },
    });
  } catch (err) {
    console.error('[WhatsApp] could not append Inbox event:', (err as Error)?.message || 'unknown error');
    return 0;
  }
}
