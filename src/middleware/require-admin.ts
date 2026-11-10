import type { Request, Response, NextFunction } from 'express';
import { employees } from '../db/employees';
import { hasPermission } from '../services/employee-access';

/** Owner keeps full access. Employee sessions are scoped to an explicit allowlist. */
export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const session = (req as any).session || {};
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
    const base = req.baseUrl || '';
    let permission = '';
    if (base === '/api/customers') permission = req.method === 'GET' ? 'customers.read' : 'customers.write';
    else if (base === '/api/leads' && req.method === 'GET') permission = 'leads.read';
    else if (base === '/api/crm' && req.method === 'GET') permission = 'crm.read';
    else if (base === '/api/tasks') permission = req.method === 'GET' ? 'tasks.read' : 'tasks.write';
    else if (base === '/api/finance') permission = req.method === 'GET' ? 'finance.read' : 'finance.write';
    else if (base === '/api/reports' && req.method === 'GET') permission = 'reports.read';
    else if (base === '/api/whatsapp') permission = req.method === 'GET' ? 'whatsapp.read' : 'whatsapp.write';
    if (permission && hasPermission(session.employeeRole, permission)) return next();
    res.status(403).json({ error: 'Forbidden', message: 'Your employee role does not allow this action.' });
  }).catch(next);
}
