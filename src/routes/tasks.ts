import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireAdmin } from '../middleware/require-admin';
import { work, type TaskCategory, type TaskOutcome, type TaskPriority, type TaskStatus } from '../db/work';
import { ValidationError, bodyOf, optionalText, rejectUnknownFields, requireText } from '../services/crm-validation';

export const tasksRouter = Router();
const priorities: TaskPriority[] = ['low', 'normal', 'high', 'urgent'];
const statuses: TaskStatus[] = ['open', 'in_progress', 'waiting_customer', 'waiting_bank', 'waiting_vehicle', 'completed', 'cancelled'];
const categories: TaskCategory[] = ['call', 'whatsapp', 'meeting', 'showroom_visit', 'test_drive', 'financing', 'documents', 'vehicle_sourcing', 'other', 'general'];
const outcomes: TaskOutcome[] = ['contacted_successfully', 'no_answer', 'phone_switched_off', 'customer_requested_callback', 'customer_interested', 'customer_not_interested', 'changed_vehicle_preference', 'changed_budget', 'waiting_for_financing', 'waiting_for_vehicle_availability', 'deal_completed', 'other'];

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try { await fn(req, res); } catch (e) {
      if (e instanceof ValidationError) return void res.status(400).json({ error: e.message, field: e.field });
      next(e);
    }
  };
}
function id(v: unknown) { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; }
function actor(req: Request) { const s = (req as any).session || {}; return s.isAdmin ? 'admin' : `employee:${s.employeeId}`; }
function session(req: Request) { return (req as any).session || {}; }
function parseDate(value: unknown, field: string): string {
  const raw = requireText(value, field, 40);
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw new ValidationError(`A valid ${field} is required`, field);
  return d.toISOString();
}
function optionalDate(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) throw new ValidationError(`A valid ${field} is required`, field);
  return d.toISOString();
}

tasksRouter.get('/summary', requireAdmin, handle(async (req, res) => {
  const s = session(req);
  const employeeId = s.isAdmin ? (req.query.employeeId === undefined ? undefined : id(req.query.employeeId) ?? undefined) : Number(s.employeeId);
  res.json({ summary: await work.summary({ employeeId }) });
}));

tasksRouter.get('/', requireAdmin, handle(async (req, res) => {
  const s = session(req);
  const customerId = req.query.customerId === undefined ? undefined : id(req.query.customerId);
  if (req.query.customerId !== undefined && !customerId) return void res.status(400).json({ error: 'Invalid customer id' });
  const status = req.query.status === undefined ? undefined : String(req.query.status) as TaskStatus;
  if (status && !statuses.includes(status)) return void res.status(400).json({ error: 'Invalid task status' });
  const category = req.query.category === undefined ? undefined : String(req.query.category) as TaskCategory;
  if (category && !categories.includes(category)) return void res.status(400).json({ error: 'Invalid task category' });
  const priority = req.query.priority === undefined ? undefined : String(req.query.priority) as TaskPriority;
  if (priority && !priorities.includes(priority)) return void res.status(400).json({ error: 'Invalid task priority' });
  const employeeId = s.isAdmin ? (req.query.employeeId === undefined ? undefined : id(req.query.employeeId) ?? undefined) : Number(s.employeeId);
  const dueBefore = optionalDate(req.query.dueBefore, 'dueBefore');
  const dueAfter = optionalDate(req.query.dueAfter, 'dueAfter');
  const overdue = req.query.overdue === 'true';
  const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 120) : undefined;
  const limit = req.query.limit === undefined ? undefined : Math.min(Math.max(Number(req.query.limit) || 100, 1), 300);
  const offset = req.query.offset === undefined ? undefined : Math.max(Number(req.query.offset) || 0, 0);
  const filters = { employeeId, customerId: customerId ?? undefined, status, category, priority, dueBefore, dueAfter, overdue, search, limit, offset } as any;
  const [tasks, total] = await Promise.all([work.listTasks(filters), work.countTasks(filters)]);
  res.json({ tasks, total });
}));

tasksRouter.post('/', requireAdmin, handle(async (req, res) => {
  const s = session(req), body = bodyOf(req.body);
  rejectUnknownFields(body, ['customerId', 'employeeId', 'title', 'description', 'dueAt', 'priority', 'category', 'status']);
  const customerId = id(body.customerId);
  const employeeId = s.isAdmin ? id(body.employeeId) : Number(s.employeeId);
  if (!customerId || !employeeId) throw new ValidationError('Valid customer and employee are required');
  if (!s.isAdmin) {
    const assignment = await work.currentAssignment(customerId);
    if (!assignment || assignment.employeeId !== Number(s.employeeId)) return void res.status(403).json({ error: 'You can only create tasks for customers assigned to you' });
  }
  const title = requireText(body.title, 'title', 180);
  const dueAt = parseDate(body.dueAt, 'dueAt');
  const priority = (body.priority ?? 'normal') as TaskPriority;
  if (!priorities.includes(priority)) throw new ValidationError('Invalid priority', 'priority');
  const category = (body.category ?? 'general') as TaskCategory;
  if (!categories.includes(category)) throw new ValidationError('Invalid category', 'category');
  const initialStatus = (body.status ?? 'open') as TaskStatus;
  if (!statuses.includes(initialStatus) || initialStatus === 'completed' || initialStatus === 'cancelled') throw new ValidationError('Invalid initial status', 'status');
  try {
    const task = await work.createTask({ customerId, employeeId, title, description: optionalText(body.description, 'description', 2000), dueAt, priority, category }, actor(req));
    const finalTask = (task && initialStatus !== 'open') ? await work.updateTaskStatus(task.id, initialStatus, actor(req)) : task;
    res.status(201).json({ task: finalTask });
  } catch (e) {
    if (e instanceof Error && e.message === 'CUSTOMER_NOT_FOUND') return void res.status(404).json({ error: 'Customer not found' });
    if (e instanceof Error && e.message === 'ACTIVE_EMPLOYEE_REQUIRED') return void res.status(400).json({ error: 'An active employee is required' });
    throw e;
  }
}));

tasksRouter.patch('/:id', requireAdmin, handle(async (req, res) => {
  const taskId = id(req.params.id); if (!taskId) return void res.status(400).json({ error: 'Invalid task id' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['title', 'description', 'dueAt', 'priority', 'status', 'category', 'employeeId', 'outcome', 'outcomeNote']);
  const s = session(req), existing = await work.getTask(taskId);
  if (!existing) return void res.status(404).json({ error: 'Task not found' });
  if (!s.isAdmin && existing.assignedEmployeeId !== Number(s.employeeId)) return void res.status(403).json({ error: 'You can only update tasks assigned to you' });

  const patch: any = {};
  if (body.title !== undefined) patch.title = requireText(body.title, 'title', 180);
  if (body.description !== undefined) patch.description = optionalText(body.description, 'description', 2000);
  if (body.dueAt !== undefined) patch.dueAt = parseDate(body.dueAt, 'dueAt');
  if (body.priority !== undefined) { if (!priorities.includes(body.priority as TaskPriority)) throw new ValidationError('Invalid priority', 'priority'); patch.priority = body.priority; }
  if (body.status !== undefined) { if (!statuses.includes(body.status as TaskStatus)) throw new ValidationError('Invalid task status', 'status'); patch.status = body.status; }
  if (body.category !== undefined) { if (!categories.includes(body.category as TaskCategory)) throw new ValidationError('Invalid category', 'category'); patch.category = body.category; }
  if (body.employeeId !== undefined) {
    if (!s.isAdmin) return void res.status(403).json({ error: 'Only the owner can reassign tasks' });
    const employeeId = id(body.employeeId); if (!employeeId) throw new ValidationError('Valid employee is required', 'employeeId');
    patch.assignedEmployeeId = employeeId;
  }
  if (body.outcome !== undefined) {
    if (body.outcome === null || body.outcome === '') patch.outcome = null;
    else { if (!outcomes.includes(body.outcome as TaskOutcome)) throw new ValidationError('Invalid outcome', 'outcome'); patch.outcome = body.outcome; }
  }
  if (body.outcomeNote !== undefined) patch.outcomeNote = optionalText(body.outcomeNote, 'outcomeNote', 2000);
  try {
    const task = await work.updateTask(taskId, patch, actor(req));
    res.json({ task });
  } catch (e) {
    if (e instanceof Error && e.message === 'ACTIVE_EMPLOYEE_REQUIRED') return void res.status(400).json({ error: 'An active employee is required' });
    throw e;
  }
}));

tasksRouter.patch('/:id/status', requireAdmin, handle(async (req, res) => {
  const taskId = id(req.params.id); if (!taskId) return void res.status(400).json({ error: 'Invalid task id' });
  const body = bodyOf(req.body); rejectUnknownFields(body, ['status']);
  const status = body.status as TaskStatus; if (!statuses.includes(status)) throw new ValidationError('Valid task status is required', 'status');
  const s = session(req), existing = await work.getTask(taskId); if (!existing) return void res.status(404).json({ error: 'Task not found' });
  if (!s.isAdmin && existing.assignedEmployeeId !== Number(s.employeeId)) return void res.status(403).json({ error: 'You can only update tasks assigned to you' });
  res.json({ task: await work.updateTaskStatus(taskId, status, actor(req)) });
}));
