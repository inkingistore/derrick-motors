/**
 * Phase 2 scoping for WhatsApp Inbox SSE events.
 *
 * The stream is shared, but delivery and payloads are per-principal. An event
 * tied to a conversation is delivered only when the caller may view that
 * conversation; fields already forbidden for the caller are stripped before it
 * is written to the stream.
 */
import type { AuthPrincipal } from './auth-principal';
import type { WhatsAppConversation } from '../db/whatsapp-conversations';
import type { WhatsAppMessage } from '../db/whatsapp-inbox';
import { canAccessCentralInbox, canViewConversation } from './access-policy';
import { redactMessageForPrincipal } from './redaction';

export interface ScopedInboxEvent {
  type?: string;
  reason?: string | null;
  conversationId?: number | null;
  messageId?: number | null;
  payload?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Events with no conversation id are central-inbox only (owner/support). */
export function canDeliverInboxEvent(
  principal: AuthPrincipal | null | undefined,
  event: ScopedInboxEvent,
  conversation: WhatsAppConversation | null | undefined,
): boolean {
  if (event.conversationId != null) {
    if (!conversation || Number(conversation.id) !== Number(event.conversationId)) return false;
    return canViewConversation(principal, conversation, { hideExistence: true, legacyFallback: false }).allowed;
  }
  // Unattributed broadcasts never leak to a sales stream; they have no source
  // seller we could authorize against.
  return canAccessCentralInbox(principal);
}

export function redactInboxEventForPrincipal(
  event: ScopedInboxEvent,
  principal: AuthPrincipal | null | undefined,
): Record<string, unknown> {
  const flattened: Record<string, unknown> = {
    ...event,
    ...(event.payload ?? {}),
  };
  delete flattened.payload;
  return redactMessageForPrincipal(flattened, principal);
}

/** Convenience for message records returned with an event payload. */
export function redactInboxMessageForPrincipal(
  message: WhatsAppMessage,
  principal: AuthPrincipal | null | undefined,
): Record<string, unknown> {
  return redactMessageForPrincipal(message as unknown as Record<string, unknown>, principal);
}
