import type { AuthPrincipal } from './auth-principal';
import { isOwner } from './auth-principal';

export type PolicyDecision = { allowed: true } | { allowed: false; reason: string; status: 403 | 404 };

const DENY: PolicyDecision = { allowed: false, reason: 'Forbidden', status: 403 };
const HIDE: PolicyDecision = { allowed: false, reason: 'Not found', status: 404 };

export function canAccessCentralInbox(principal: AuthPrincipal | null | undefined): boolean {
  if (isOwner(principal)) return true;
  return principal?.type === 'employee' && principal.role === 'support';
}

export function canViewCustomer(
  principal: AuthPrincipal | null | undefined,
  customer: { originalSourceSellerEmployeeId?: number | null; currentRelationshipOwnerEmployeeId?: number | null },
  options: { hideExistence?: boolean; legacyAssignmentFallback?: boolean } = {},
): PolicyDecision {
  if (isOwner(principal)) return { allowed: true };
  if (!principal || principal.type !== 'employee' || !Number.isSafeInteger(principal.employeeId)) {
    return options.hideExistence ? HIDE : DENY;
  }
  if (principal.role === 'support') return options.hideExistence ? HIDE : DENY;
  if (principal.role === 'sales') {
    const originalSourceSellerEmployeeId = customer.originalSourceSellerEmployeeId;
    if (Number.isSafeInteger(originalSourceSellerEmployeeId)) {
      return originalSourceSellerEmployeeId === principal.employeeId ? { allowed: true } : (options.hideExistence ? HIDE : DENY);
    }
    // Phase 1 foundation: original source field may not exist yet. Legacy fallback is
    // explicit opt-in for pre-Phase-5 routes only; default is deny (safe).
    if (options.legacyAssignmentFallback && Number.isSafeInteger(customer.currentRelationshipOwnerEmployeeId)) {
      return customer.currentRelationshipOwnerEmployeeId === principal.employeeId ? { allowed: true } : (options.hideExistence ? HIDE : DENY);
    }
    return options.hideExistence ? HIDE : DENY;
  }
  // Other roles have no default customer-record ownership access in the new model.
  return options.hideExistence ? HIDE : DENY;
}

export function canViewConversation(
  principal: AuthPrincipal | null | undefined,
  conversation: {
    originalSourceSellerEmployeeId?: number | null;
    assignedEmployeeId?: number | null;
    employeeId?: number | null;
  },
  options: { hideExistence?: boolean; legacyFallback?: boolean } = {},
): PolicyDecision {
  if (isOwner(principal)) return { allowed: true };
  if (!principal || principal.type !== 'employee' || !Number.isSafeInteger(principal.employeeId)) {
    return options.hideExistence ? HIDE : DENY;
  }
  if (principal.role === 'support') return { allowed: true }; // redacted DTO required by caller
  if (principal.role === 'sales') {
    const sourceSeller = conversation.originalSourceSellerEmployeeId;
    if (Number.isSafeInteger(sourceSeller)) {
      return sourceSeller === principal.employeeId ? { allowed: true } : (options.hideExistence ? HIDE : DENY);
    }
    if (options.legacyFallback) {
      const ownerId = conversation.assignedEmployeeId ?? conversation.employeeId;
      if (Number.isSafeInteger(ownerId)) {
        return ownerId === principal.employeeId ? { allowed: true } : (options.hideExistence ? HIDE : DENY);
      }
    }
    return options.hideExistence ? HIDE : DENY;
  }
  return options.hideExistence ? HIDE : DENY;
}

export function canReplyConversation(
  principal: AuthPrincipal | null | undefined,
  conversation: { originalSourceSellerEmployeeId?: number | null; assignedEmployeeId?: number | null; employeeId?: number | null },
  options: { hideExistence?: boolean; legacyFallback?: boolean } = {},
): PolicyDecision {
  // Same visibility rule as view; sender/routing constraints are enforced separately.
  return canViewConversation(principal, conversation, options);
}

export function canChangeOwnership(principal: AuthPrincipal | null | undefined): PolicyDecision {
  return isOwner(principal) ? { allowed: true } : DENY;
}

export function canViewCommission(principal: AuthPrincipal | null | undefined): PolicyDecision {
  return isOwner(principal) ? { allowed: true } : DENY;
}

export function canViewPayroll(principal: AuthPrincipal | null | undefined): PolicyDecision {
  return isOwner(principal) ? { allowed: true } : DENY;
}

export function canManageWhatsappNumberAdmin(principal: AuthPrincipal | null | undefined): PolicyDecision {
  return isOwner(principal) ? { allowed: true } : DENY;
}
