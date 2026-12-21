import type { Request, Response, NextFunction } from 'express';
import { employees } from '../db/employees';
import { hasPermission } from '../services/employee-access';
import { resolvePrincipal } from '../services/auth-principal';

/** Owner keeps full access. Employee sessions are scoped to an explicit allowlist. */
export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const session = (req as any).session || {};
  const principal = resolvePrincipal(session);
  if (principal) (req as any).authPrincipal = principal;
  if (session.isAdmin) return next();
  if (!session.employeeId || !session.employeeRole || !Number.isSafeInteger(session.authVersion)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  employees.sessionIsValid(session.employeeId, session.authVersion).then((valid) => {
    if (!valid) {
      (req as any).__clearStatelessSession?.();
      res.status(401).json({ error: 'Session expired or employee account disabled' });
      return;
    }
    // Refresh resolved principal after validation (defensive).
    const validatedPrincipal = resolvePrincipal((req as any).session || session);
    if (validatedPrincipal) (req as any).authPrincipal = validatedPrincipal;
    const base = req.baseUrl || '';
    // Appearance is personal to every authenticated employee, including roles
    // without an explicit admin-area permission.
    if (base === '/api/admin' && req.path === '/preferences') return next();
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
    if (permission && hasPermission(session.employeeRole, permission)) return next();
    res.status(403).json({ error: 'Forbidden', message: 'Your employee role does not allow this action.' });
  }).catch(next);
}
