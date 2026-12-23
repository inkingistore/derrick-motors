import type { Request, Response, NextFunction } from 'express';
import { employees } from '../db/employees';
import { authSessions } from '../db/auth-sessions';
import { resolvePrincipal } from '../services/auth-principal';

/** Owner keeps full access. Employee sessions are scoped to explicit permissions (role defaults + per-employee overrides). */
export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const session = (req as any).session || {};
  const principal = resolvePrincipal(session);
  if (principal) (req as any).authPrincipal = principal;

  const ensureSession = async (): Promise<boolean> => {
    if (!session.sid) return true; // legacy cookie (pre-session-tracking) still relies on authVersion/role checks
    const active = await authSessions.isActive(String(session.sid));
    if (!active) {
      (req as any).__clearStatelessSession?.();
      res.status(401).json({ error: 'Session expired or revoked' });
      return false;
    }
    authSessions.touch(String(session.sid)).catch(() => undefined);
    return true;
  };

  if (session.isAdmin) {
    ensureSession()
      .then((ok) => { if (ok) next(); })
      .catch(() => { (req as any).__clearStatelessSession?.(); res.status(401).json({ error: 'Session expired or revoked' }); });
    return;
  }

  if (!session.employeeId || !session.employeeRole || !Number.isSafeInteger(session.authVersion)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  ensureSession()
    .then(async (ok) => {
      if (!ok) return;
      const employee = await employees.getById(Number(session.employeeId));
      if (!employee || employee.status !== 'active' || !(await employees.sessionIsValid(employee.id, session.authVersion))) {
        (req as any).__clearStatelessSession?.();
        res.status(401).json({ error: 'Session expired or employee account disabled' });
        return;
      }
      // Refresh resolved principal/role after validation.
      session.employeeRole = employee.role;
      const validatedPrincipal = resolvePrincipal((req as any).session || session);
      if (validatedPrincipal) (req as any).authPrincipal = validatedPrincipal;
      (req as any).employee = employee;

      const base = req.baseUrl || '';
      // Personal endpoints for any authenticated employee.
      if (base === '/api/admin' && (req.path === '/preferences' || req.path === '/me' || req.path === '/my-profile' || req.path === '/my-activity' || req.path === '/logout' || req.path === '/my-sessions' || req.path === '/my-sessions/revoke-all')) return next();

      let permission = '';
      if (base === '/api/customers') permission = req.method === 'GET' ? 'customers.read' : 'customers.write';
      else if (base === '/api/leads') permission = req.method === 'GET' ? 'leads.read' : 'leads.write';
      else if (base === '/api/crm') permission = req.method === 'GET' ? 'crm.read' : 'crm.write';
      else if (base === '/api/tasks') permission = req.method === 'GET' ? 'tasks.read' : 'tasks.write';
      else if (base === '/api/finance') permission = req.method === 'GET' ? 'finance.read' : 'finance.write';
      else if (base === '/api/reports') permission = req.method === 'GET' ? 'reports.read' : 'reports.write';
      else if (base === '/api/whatsapp') permission = req.method === 'GET' ? 'whatsapp.read' : 'whatsapp.write';
      else if (base === '/api/loans') permission = req.method === 'GET' ? 'loans.read' : 'loans.write';
      else if (base === '/api/cars') permission = req.method === 'GET' ? 'cars.read' : 'cars.write';
      else if (base === '/api/vehicle-requests') permission = req.method === 'GET' ? 'vehicle-requests.read' : 'vehicle-requests.write';
      else if (base === '/api/charging') permission = req.method === 'GET' ? 'charging.read' : 'charging.write';
      else if (base === '/api/discovery') permission = req.method === 'GET' ? 'discovery.read' : 'discovery.write';
      else if (base === '/api/showroom-partnerships') permission = req.method === 'GET' ? 'showroom.read' : 'showroom.write';
      else if (base === '/api/notifications') permission = req.method === 'GET' ? 'notifications.read' : 'notifications.write';
      else if (base === '/api/contracts') permission = req.method === 'GET' ? 'contracts.read' : 'contracts.write';
      else if (base === '/api/settings' || base === '/api/categories') permission = req.method === 'GET' ? 'settings.read' : 'settings.write';

      if (permission && await employees.hasPermission(employee, permission)) return next();
      // Default deny: unmapped route families and unpermitted actions are rejected.
      res.status(403).json({ error: 'Forbidden', message: 'Your employee role does not allow this action.' });
    })
    .catch(next);
}
