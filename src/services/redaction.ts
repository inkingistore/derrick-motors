import type { AuthPrincipal } from './auth-principal';
import { isOwner } from './auth-principal';

export type RedactionRole = 'owner' | 'sales' | 'support' | 'other';

export function redactionRoleForPrincipal(principal: AuthPrincipal | null | undefined): RedactionRole {
  if (isOwner(principal)) return 'owner';
  if (principal?.type === 'employee' && principal.role === 'support') return 'support';
  if (principal?.type === 'employee' && principal.role === 'sales') return 'sales';
  return 'other';
}

const FORBIDDEN_CONVERSATION_FIELDS_FOR_SUPPORT = [
  'phoneNumberId',
  'employeeId',
  'assignedEmployeeId',
  'assignedEmployeeName',
  'originalSourceSellerEmployeeId',
  'currentRelationshipOwnerEmployeeId',
  'originalSourceWhatsappNumberId',
  'sourceSellerName',
  'sourceNumber',
  'sourceNumberId',
  'displayNumber',
  'commission',
  'commissionAmount',
  'payout',
  'payroll',
] as const;

const FORBIDDEN_MESSAGE_FIELDS_FOR_SUPPORT = [
  'phoneNumberId',
  'employeeId',
  'assignedEmployeeId',
  'assignedEmployeeName',
  'originalSourceSellerEmployeeId',
  'currentRelationshipOwnerEmployeeId',
  'storagePath',
  'metaAccessToken',
] as const;

function omitFields<T extends Record<string, unknown>>(obj: T, fields: readonly string[]): Partial<T> {
  const out: Record<string, unknown> = { ...obj };
  for (const field of fields) {
    delete out[field];
  }
  return out as Partial<T>;
}

export function redactConversationForPrincipal<T extends Record<string, unknown>>(
  conversation: T,
  principal: AuthPrincipal | null | undefined,
): Partial<T> {
  const role = redactionRoleForPrincipal(principal);
  if (role === 'owner') return { ...conversation };
  if (role === 'support') return omitFields(conversation, FORBIDDEN_CONVERSATION_FIELDS_FOR_SUPPORT);
  // Sales/other: do not expose cross-seller attribution fields by default.
  return omitFields(conversation, ['originalSourceSellerEmployeeId', 'currentRelationshipOwnerEmployeeId', 'originalSourceWhatsappNumberId']);
}

export function redactMessageForPrincipal<T extends Record<string, unknown>>(
  message: T,
  principal: AuthPrincipal | null | undefined,
): Partial<T> {
  const role = redactionRoleForPrincipal(principal);
  if (role === 'owner') return { ...message };
  if (role === 'support') return omitFields(message, FORBIDDEN_MESSAGE_FIELDS_FOR_SUPPORT);
  return omitFields(message, ['originalSourceSellerEmployeeId', 'currentRelationshipOwnerEmployeeId', 'storagePath', 'metaAccessToken']);
}

export function redactConversationListForPrincipal<T extends Record<string, unknown>>(
  conversations: T[],
  principal: AuthPrincipal | null | undefined,
): Array<Partial<T>> {
  return conversations.map((c) => redactConversationForPrincipal(c, principal));
}

export function redactMessagesForPrincipal<T extends Record<string, unknown>>(
  messages: T[],
  principal: AuthPrincipal | null | undefined,
): Array<Partial<T>> {
  return messages.map((m) => redactMessageForPrincipal(m, principal));
}
