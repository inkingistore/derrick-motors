import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireAdmin } from '../middleware/require-admin';
import { customers, CUSTOMER_WRITABLE_FIELDS } from '../db/customers';
import { ValidationError, bodyOf, optionalEnum, optionalMoney, optionalText, requireText, rejectUnknownFields } from '../services/crm-validation';
import { CUSTOMER_SETTABLE_STATUSES, CUSTOMER_SOURCES, CUSTOMER_STATUSES } from '../services/customer-types';
import { work } from '../db/work';
import { sql } from '../db/connection';
import { activity } from '../db/activity';
import { employees } from '../db/employees';

/** Private Customer 360 endpoints. Every route is protected by the admin session. */
export const customersRouter = Router();
const ACTOR = 'admin';

function redactCustomerForSession<T extends Record<string, any>>(customer: T, req: Request): T {
  const session = (req as any).session || {};
  if (session.isAdmin) return customer;
  const clone: any = { ...customer };
  // Source/commission attribution is confidential. Non-owner employees may work
  // the customer but must not see original source/referrer attribution details.
  delete clone.sourceType;
  delete clone.sourceName;
  delete clone.referrerName;
  delete clone.referrerPhone;
  delete clone.originalSourceSellerEmployeeId;
  delete clone.sourceReviewStatus;
  delete clone.sourceApprovedBy;
  delete clone.sourceApprovedAt;
  delete clone.showroomHelpRequired;
  delete clone.showroomHelpApprovedBy;
  delete clone.showroomHelpApprovedAt;
  return clone;
}
function redactCustomersForSession<T extends Record<string, any>>(rows: T[], req: Request): T[] {
  return rows.map((r) => redactCustomerForSession(r, req));
}

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try { await fn(req, res); }
    catch (err) {
      if (err instanceof ValidationError) {
        res.status(400).json({ error: err.message, field: err.field });
        return;
      }
      next(err);
    }
  };
}

async function employeeCanAccess(req: Request, customerId: number): Promise<boolean> {
  const session = (req as any).session || {};
  if (session.isAdmin) return true;
  const assignment = await work.currentAssignment(customerId);
  return !!assignment && assignment.employeeId === Number(session.employeeId);
}

function positiveId(value: unknown): number | null {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

customersRouter.get('/', requireAdmin, handle(async (req, res) => {
  const status = optionalEnum(CUSTOMER_STATUSES, req.query.status, 'status') ?? undefined;
  const search = optionalText(req.query.search, 'search', 120) ?? undefined;
  const includeArchived = req.query.includeArchived === 'true';
  const session = (req as any).session || {};
  const rows = await customers.list({ status, search, includeArchived, assignedEmployeeId: session.isAdmin ? undefined : Number(session.employeeId) });
  res.json({ customers: redactCustomersForSession(rows, req) });
}));

customersRouter.get('/candidates', requireAdmin, handle(async (req, res) => {
  const name = requireText(req.query.name, 'name', 200);
  const phone = optionalText(req.query.phone, 'phone', 40);
  res.json({ candidates: await customers.candidates(name, { phone }) });
}));

customersRouter.post('/', requireAdmin, handle(async (req, res) => {
  const body = bodyOf(req.body);
  rejectUnknownFields(body, [...CUSTOMER_WRITABLE_FIELDS, 'status']);
  const budgetMin = optionalMoney(body.budgetMin, 'budgetMin');
  const budgetMax = optionalMoney(body.budgetMax, 'budgetMax');
  if (budgetMin !== null && budgetMax !== null && budgetMin > budgetMax) throw new ValidationError('Minimum budget cannot exceed maximum budget', 'budgetMin');
  const session = (req as any).session || {};
  const actor = session.isAdmin ? 'admin' : `employee:${session.employeeId}`;
  const customer = await customers.create({
    name: requireText(body.name, 'name', 200),
    phone: optionalText(body.phone, 'phone', 40),
    email: optionalText(body.email, 'email', 200),
    whatsapp: optionalText(body.whatsapp, 'whatsapp', 40),
    location: optionalText(body.location, 'location', 200),
    city: optionalText(body.city, 'city', 100),
    country: optionalText(body.country, 'country', 2),
    company: optionalText(body.company, 'company', 200),
    sourceType: optionalEnum(CUSTOMER_SOURCES, body.sourceType, 'sourceType') ?? 'unknown',
    sourceName: optionalText(body.sourceName, 'sourceName', 200),
    referrerName: optionalText(body.referrerName, 'referrerName', 200),
    referrerPhone: optionalText(body.referrerPhone, 'referrerPhone', 40),
    vehicleInterest: optionalText(body.vehicleInterest, 'vehicleInterest', 300),
    budgetMin, budgetMax,
    notes: optionalText(body.notes, 'notes', 4000),
    status: optionalEnum(CUSTOMER_SETTABLE_STATUSES, body.status, 'status') ?? 'prospect',
  }, actor);
  if (!session.isAdmin && session.employeeId) await work.assign(customer.id, Number(session.employeeId), `employee:${session.employeeId}`, 'Automatically assigned to creating employee');
  res.status(201).json({ customer: redactCustomerForSession(customer as any, req), candidates: await customers.candidates(customer.name, { excludeId: customer.id, phone: customer.phone }) });
}));

customersRouter.get('/:id', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id);
  if (!id) return void res.status(400).json({ error: 'Invalid customer id' });
  const customer = await customers.get(id);
  if (!customer) return void res.status(404).json({ error: 'Customer not found' });
  if (!await employeeCanAccess(req, id)) return void res.status(403).json({ error: 'This customer is not assigned to you' });
  res.json({ customer: redactCustomerForSession(customer as any, req), leads: await customers.linkedLeads(id), links: await customers.links(id) });
}));

customersRouter.put('/:id', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id);
  if (!id) return void res.status(400).json({ error: 'Invalid customer id' });
  if (!await employeeCanAccess(req, id)) return void res.status(403).json({ error: 'This customer is not assigned to you' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, CUSTOMER_WRITABLE_FIELDS);
  const optionalPatch = (key: string, max: number) => body[key] === undefined ? undefined : optionalText(body[key], key, max);
  const budgetMin = body.budgetMin === undefined ? undefined : optionalMoney(body.budgetMin, 'budgetMin');
  const budgetMax = body.budgetMax === undefined ? undefined : optionalMoney(body.budgetMax, 'budgetMax');
  const current = await customers.get(id);
  if (!current) return void res.status(404).json({ error: 'Customer not found' });
  const finalMin = budgetMin === undefined ? current.budgetMin : budgetMin;
  const finalMax = budgetMax === undefined ? current.budgetMax : budgetMax;
  if (finalMin !== null && finalMax !== null && finalMin > finalMax) throw new ValidationError('Minimum budget cannot exceed maximum budget', 'budgetMin');
  const patch = {
    name: body.name === undefined ? undefined : requireText(body.name, 'name', 200),
    phone: optionalPatch('phone', 40),
    email: optionalPatch('email', 200),
    whatsapp: optionalPatch('whatsapp', 40),
    location: optionalPatch('location', 200),
    city: optionalPatch('city', 100),
    country: optionalPatch('country', 2),
    company: optionalPatch('company', 200),
    sourceType: body.sourceType === undefined ? undefined : (optionalEnum(CUSTOMER_SOURCES, body.sourceType, 'sourceType') ?? 'unknown'),
    sourceName: optionalPatch('sourceName', 200),
    referrerName: optionalPatch('referrerName', 200),
    referrerPhone: optionalPatch('referrerPhone', 40),
    vehicleInterest: optionalPatch('vehicleInterest', 300),
    budgetMin, budgetMax,
    notes: optionalPatch('notes', 4000),
  };
  const customer = await customers.update(id, patch, ACTOR);
  if (!customer) return void res.status(404).json({ error: 'Customer not found' });
  res.json({ customer: redactCustomerForSession(customer as any, req) });
}));

customersRouter.patch('/:id/status', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id);
  if (!id) return void res.status(400).json({ error: 'Invalid customer id' });
  if (!await employeeCanAccess(req, id)) return void res.status(403).json({ error: 'This customer is not assigned to you' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['status']);
  const status = optionalEnum(CUSTOMER_SETTABLE_STATUSES, body.status, 'status');
  if (!status) throw new ValidationError('A valid status is required', 'status');
  const customer = await customers.setStatus(id, status, ACTOR);
  if (!customer) return void res.status(404).json({ error: 'Customer not found' });
  res.json({ customer: redactCustomerForSession(customer as any, req) });
}));

customersRouter.post('/:id/archive', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id);
  if (!id) return void res.status(400).json({ error: 'Invalid customer id' });
  if (!await employeeCanAccess(req, id)) return void res.status(403).json({ error: 'This customer is not assigned to you' });
  const body = bodyOf(req.body ?? {});
  rejectUnknownFields(body, ['reason']);
  const reason = optionalText(body.reason, 'reason', 1000);
  const customer = await customers.archive(id, reason, ACTOR);
  if (!customer) return void res.status(404).json({ error: 'Customer not found' });
  res.json({ customer: redactCustomerForSession(customer as any, req) });
}));



/** Owner-only approval of the declared customer source and showroom-help need. */
customersRouter.patch('/:id/owner-approval', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can approve customer source or showroom assistance' });
  const id = positiveId(req.params.id);
  if (!id) return void res.status(400).json({ error: 'Invalid customer id' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['sourceDecision', 'showroomHelpRequired', 'note']);
  const sourceDecision = body.sourceDecision === undefined ? undefined : optionalEnum(['approved', 'rejected'] as const, body.sourceDecision, 'sourceDecision');
  const showroomHelpRequired = body.showroomHelpRequired === undefined ? undefined : body.showroomHelpRequired;
  if (showroomHelpRequired !== undefined && typeof showroomHelpRequired !== 'boolean') throw new ValidationError('showroomHelpRequired must be true or false', 'showroomHelpRequired');
  if (sourceDecision === undefined && showroomHelpRequired === undefined) throw new ValidationError('At least one owner decision is required');
  const current = await sql.get('SELECT id,source_type,referrer_name FROM customers WHERE id=? AND archived_at IS NULL', [id]);
  if (!current) return void res.status(404).json({ error: 'Customer not found' });
  const actor = 'owner';
  if (sourceDecision !== undefined) {
    await sql.run(`UPDATE customers SET source_review_status=?, source_approved_by=?, source_approved_at=${sql.nowExpr}, updated_at=${sql.nowExpr} WHERE id=?`, [sourceDecision, actor, id]);
    await activity.log({ subjectType: 'customer', subjectId: id, actor, action: 'customer_source_owner_reviewed', toState: sourceDecision, detail: { sourceType: (current as any).source_type, referrerName: (current as any).referrer_name, note: optionalText(body.note, 'note', 1000) } });
  }
  if (showroomHelpRequired !== undefined) {
    await sql.run(`UPDATE customers SET showroom_help_required=?, showroom_help_approved_by=?, showroom_help_approved_at=${sql.nowExpr}, updated_at=${sql.nowExpr} WHERE id=?`, [showroomHelpRequired ? 1 : 0, actor, id]);
    await activity.log({ subjectType: 'customer', subjectId: id, actor, action: 'customer_showroom_help_owner_decided', toState: showroomHelpRequired ? 'required' : 'not_required', detail: { note: optionalText(body.note, 'note', 1000) } });
  }
  res.json({ approval: await sql.get('SELECT id,source_review_status,source_approved_by,source_approved_at,showroom_help_required,showroom_help_approved_by,showroom_help_approved_at FROM customers WHERE id=?', [id]) });
}));

/**
 * Owner-only source attribution. Original source is immutable once set and is
 * never inferred from who created the customer or who is currently assigned.
 * The relationship owner is operational only and cannot change source/commission.
 */
customersRouter.patch('/:id/ownership', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can change customer ownership attribution' });
  const id = positiveId(req.params.id);
  if (!id) return void res.status(400).json({ error: 'Invalid customer id' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['originalSourceSellerEmployeeId', 'currentRelationshipOwnerEmployeeId', 'note']);
  if (body.originalSourceSellerEmployeeId === undefined && body.currentRelationshipOwnerEmployeeId === undefined) {
    throw new ValidationError('At least one ownership field is required');
  }
  const customer = await customers.get(id);
  if (!customer) return void res.status(404).json({ error: 'Customer not found' });

  const resolveEmployee = async (value: unknown, field: string): Promise<number | null> => {
    if (value === null || value === undefined) return null;
    const employeeId = positiveId(value);
    if (!employeeId) throw new ValidationError('A valid employee id is required', field);
    const employee = await employees.getById(employeeId);
    if (!employee || employee.status !== 'active') throw new ValidationError('Select an active employee', field);
    return employeeId;
  };

  try {
    if (body.originalSourceSellerEmployeeId !== undefined) {
      const sourceSellerId = await resolveEmployee(body.originalSourceSellerEmployeeId, 'originalSourceSellerEmployeeId');
      if (sourceSellerId === null) throw new ValidationError('Original source seller cannot be null', 'originalSourceSellerEmployeeId');
      await customers.setOriginalSourceSeller(id, sourceSellerId, 'owner');
    }
    if (body.currentRelationshipOwnerEmployeeId !== undefined) {
      const ownerId = await resolveEmployee(body.currentRelationshipOwnerEmployeeId, 'currentRelationshipOwnerEmployeeId');
      await customers.setCurrentRelationshipOwner(id, ownerId, 'owner');
    }
  } catch (err) {
    if (err instanceof Error && err.message === 'ORIGINAL_SOURCE_SELLER_IMMUTABLE') {
      return void res.status(409).json({ error: 'Original source seller is immutable once assigned' });
    }
    throw err;
  }
  const updated = await customers.get(id);
  res.json({
    customer: updated,
    ownership: {
      originalSourceSellerEmployeeId: updated?.originalSourceSellerEmployeeId ?? null,
      currentRelationshipOwnerEmployeeId: updated?.currentRelationshipOwnerEmployeeId ?? null,
    },
  });
}));

customersRouter.get('/:id/assignment', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id); if (!id) return void res.status(400).json({ error: 'Invalid customer id' });
  const customer = await customers.get(id); if (!customer) return void res.status(404).json({ error: 'Customer not found' });
  const assignment = await work.currentAssignment(id); const session = (req as any).session || {};
  if (!session.isAdmin && assignment?.employeeId !== Number(session.employeeId)) return void res.status(403).json({ error: 'This customer is not assigned to you' });
  res.json({ assignment, history: session.isAdmin ? await work.assignmentHistory(id) : undefined });
}));

customersRouter.post('/:id/assignment', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  const employee = (req as any).employee;
  if (!session.isAdmin && (!employee || !(await employees.hasPermission(employee, 'customers.assign')))) {
    return void res.status(403).json({ error: 'Your role does not allow assigning customers' });
  }
  const id = positiveId(req.params.id); if (!id) return void res.status(400).json({ error: 'Invalid customer id' });
  const customer = await customers.get(id); if (!customer || customer.status === 'archived') return void res.status(404).json({ error: 'Active customer not found' });
  const body = bodyOf(req.body); rejectUnknownFields(body, ['employeeId', 'note']);
  const employeeId = positiveId(body.employeeId); if (!employeeId) throw new ValidationError('A valid employee is required', 'employeeId');
  const note = optionalText(body.note, 'note', 1000);
  const actor = session.isAdmin ? 'admin' : `employee:${session.employeeId}`;
  try { res.json({ assignment: await work.assign(id, employeeId, actor, note) }); }
  catch (err) { if (err instanceof Error && err.message === 'ACTIVE_EMPLOYEE_REQUIRED') return void res.status(400).json({ error: 'Select an active employee' }); throw err; }
}));

customersRouter.post('/:id/leads', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id);
  const leadId = positiveId(bodyOf(req.body).leadId);
  if (!id || !leadId) return void res.status(400).json({ error: 'Valid customer id and leadId are required' });
  if (!await employeeCanAccess(req, id)) return void res.status(403).json({ error: 'This customer is not assigned to you' });
  res.status(201).json({ link: await customers.linkLead(id, leadId, ACTOR) });
}));

customersRouter.delete('/:id/leads/:leadId', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id);
  const leadId = positiveId(req.params.leadId);
  if (!id || !leadId) return void res.status(400).json({ error: 'Invalid customer or lead id' });
  if (!await employeeCanAccess(req, id)) return void res.status(403).json({ error: 'This customer is not assigned to you' });
  res.json({ removed: await customers.unlinkLead(id, leadId, ACTOR) });
}));


customersRouter.get('/:id/timeline', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id);
  if (!id) return void res.status(400).json({ error: 'Invalid customer id' });
  const customer = await customers.get(id);
  if (!customer) return void res.status(404).json({ error: 'Customer not found' });
  if (!await employeeCanAccess(req, id)) return void res.status(403).json({ error: 'This customer is not assigned to you' });
  const session = (req as any).session || {};
  const rows = await sql.all<{ id:number; action:string; actor:string; from_state:string|null; to_state:string|null; detail_json:string|null; created_at:string }>(
    'SELECT id, action, actor, from_state, to_state, detail_json, created_at FROM activity_events WHERE subject_type=? AND subject_id=? ORDER BY id DESC LIMIT 200',
    ['customer', id],
  );
  const sensitiveActions = new Set(['customer_source_owner_reviewed', 'customer_showroom_help_owner_reviewed']);
  const confidentialKey = /source|referrer|commission|showroom.*help|seller/i;
  const sanitizeDetail = (value: unknown): unknown => {
    if (session.isAdmin) return value;
    if (Array.isArray(value)) return value.map(sanitizeDetail);
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (!confidentialKey.test(k)) out[k] = sanitizeDetail(v);
      }
      return out;
    }
    return value;
  };
  const timeline = rows
    .filter((r) => session.isAdmin || !sensitiveActions.has(String(r.action)))
    .map((r) => {
      let detail: unknown = null;
      try { detail = r.detail_json ? JSON.parse(r.detail_json) : null; } catch { detail = null; }
      return { id: Number(r.id), action: r.action, actor: r.actor, fromState: r.from_state, toState: r.to_state, detail: sanitizeDetail(detail), createdAt: r.created_at };
    });
  res.json({ timeline });
}));

customersRouter.get('/:id/followups', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id);
  if (!id) return void res.status(400).json({ error: 'Invalid customer id' });
  const customer = await customers.get(id);
  if (!customer) return void res.status(404).json({ error: 'Customer not found' });
  if (!await employeeCanAccess(req, id)) return void res.status(403).json({ error: 'This customer is not assigned to you' });
  const session = (req as any).session || {};
  const employeeId = session.isAdmin ? undefined : Number(session.employeeId);
  const tasks = await work.listTasks({ customerId: id, employeeId, limit: 200 });
  res.json({ tasks });
}));

customersRouter.post('/:id/whatsapp-consent', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can manage WhatsApp consent' });
  const id = positiveId(req.params.id);
  if (!id) return void res.status(400).json({ error: 'Invalid customer id' });
  const customer = await customers.get(id);
  if (!customer) return void res.status(404).json({ error: 'Customer not found' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['action', 'source', 'note']);
  const action = String(body.action || '').trim().toLowerCase();
  if (action !== 'opt_in' && action !== 'opt_out' && action !== 'reconsent') {
    throw new ValidationError("action must be 'opt_in', 'opt_out' or 'reconsent'", 'action');
  }
  const actor = 'owner';
  const source = optionalText(body.source, 'source', 80) || 'admin';
  const note = optionalText(body.note, 'note', 500);
  if (action === 'opt_out') {
    await customers.setWhatsAppOptOut(id, source, actor, note);
  } else {
    await customers.setWhatsAppOptIn(id, source, actor);
  }
  const updated = await customers.get(id);
  res.json({ customer: updated ? redactCustomerForSession(updated as any, req) : updated });
}));
