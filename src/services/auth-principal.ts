export type PrincipalType = 'owner' | 'employee';

export interface AuthPrincipal {
  type: PrincipalType;
  id: string;
  isAdmin: boolean;
  employeeId?: number;
  role?: string;
  authVersion?: number;
}

export interface SessionLike {
  isAdmin?: boolean;
  employeeId?: number;
  employeeRole?: string;
  authVersion?: number;
  principalType?: PrincipalType;
  principalId?: string;
}

export function resolvePrincipal(session: SessionLike | null | undefined): AuthPrincipal | null {
  if (!session) return null;
  if (session.isAdmin) {
    const id = typeof session.principalId === 'string' && session.principalId.trim() ? session.principalId.trim() : 'owner';
    return { type: 'owner', id, isAdmin: true, role: 'owner' };
  }
  const employeeId = Number.isSafeInteger(session.employeeId) ? Number(session.employeeId) : undefined;
  const authVersion = Number.isSafeInteger(session.authVersion) ? Number(session.authVersion) : undefined;
  if (!employeeId || !session.employeeRole || authVersion == null) return null;
  const id = typeof session.principalId === 'string' && session.principalId.trim() ? session.principalId.trim() : String(employeeId);
  return {
    type: 'employee',
    id,
    isAdmin: false,
    employeeId,
    role: session.employeeRole,
    authVersion,
  };
}

export function isOwner(principal: AuthPrincipal | null | undefined): boolean {
  return principal?.type === 'owner' && principal.isAdmin === true;
}

export function isEmployee(principal: AuthPrincipal | null | undefined): boolean {
  return principal?.type === 'employee' && Number.isSafeInteger(principal.employeeId);
}

export function principalActorLabel(principal: AuthPrincipal | null | undefined): string {
  if (!principal) return 'anonymous';
  if (isOwner(principal)) return `owner:${principal.id}`;
  return `employee:${principal.employeeId ?? principal.id}`;
}
