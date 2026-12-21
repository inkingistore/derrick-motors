import crypto from 'node:crypto';
import { sql } from './connection';
import { activity } from './activity';
import { employees } from './employees';

export type TaskPriority = 'low' | 'normal' | 'high' | 'urgent';
export type TaskStatus = 'open' | 'in_progress' | 'waiting_customer' | 'waiting_bank' | 'waiting_vehicle' | 'completed' | 'cancelled';
export type TaskCategory = 'call' | 'whatsapp' | 'meeting' | 'showroom_visit' | 'test_drive' | 'financing' | 'documents' | 'vehicle_sourcing' | 'other' | 'general';
export type TaskOutcome = 'contacted_successfully' | 'no_answer' | 'phone_switched_off' | 'customer_requested_callback' | 'customer_interested' | 'customer_not_interested' | 'changed_vehicle_preference' | 'changed_budget' | 'waiting_for_financing' | 'waiting_for_vehicle_availability' | 'deal_completed' | 'other';

interface AssignmentRow { id:number; customer_id:number; employee_id:number; assigned_by:string; assigned_at:string; ended_at:string|null; ended_by:string|null; note:string|null; full_name?:string; email?:string; }
interface TaskRow { id:number; public_id:string; customer_id:number; assigned_employee_id:number; title:string; description:string|null; due_at:string; priority:string; status:string; category:string|null; outcome:string|null; outcome_note:string|null; reminder_due_sent_at:string|null; reminder_overdue_sent_at:string|null; created_by:string; created_at:string; updated_at:string; completed_at:string|null; cancelled_at:string|null; customer_name?:string; employee_name?:string; }
const NOW = sql.nowExpr;
const taskShape = (r:TaskRow) => ({
  id:Number(r.id), publicId:r.public_id, customerId:Number(r.customer_id), assignedEmployeeId:Number(r.assigned_employee_id),
  title:r.title, description:r.description, dueAt:r.due_at, priority:r.priority as TaskPriority, status:r.status as TaskStatus,
  category:(r.category || 'general') as TaskCategory, outcome:(r.outcome as TaskOutcome | null) ?? null, outcomeNote:r.outcome_note ?? null,
  reminderDueSentAt:r.reminder_due_sent_at ?? null, reminderOverdueSentAt:r.reminder_overdue_sent_at ?? null,
  createdBy:r.created_by, createdAt:r.created_at, updatedAt:r.updated_at, completedAt:r.completed_at, cancelledAt:r.cancelled_at ?? null,
  customerName:r.customer_name, employeeName:r.employee_name,
});
export type FollowUpTask = ReturnType<typeof taskShape>;

const TASK_SELECT = `SELECT t.*,c.name AS customer_name,e.full_name AS employee_name FROM followup_tasks t JOIN customers c ON c.id=t.customer_id JOIN employees e ON e.id=t.assigned_employee_id`;

export const work = {
 async currentAssignment(customerId:number) {
  const r=await sql.get<AssignmentRow>(`SELECT a.*, e.full_name, e.email FROM customer_assignments a JOIN employees e ON e.id=a.employee_id WHERE a.customer_id=? AND a.ended_at IS NULL ORDER BY a.id DESC LIMIT 1`,[customerId]);
  return r?{id:Number(r.id),customerId:Number(r.customer_id),employeeId:Number(r.employee_id),employeeName:r.full_name,email:r.email,assignedBy:r.assigned_by,assignedAt:r.assigned_at,note:r.note}:null;
 },
 async assign(customerId:number, employeeId:number, actor:string, note:string|null) {
  const employee=await employees.getById(employeeId);
  if(!employee || employee.status!=='active') throw new Error('ACTIVE_EMPLOYEE_REQUIRED');
  return sql.tx(async()=>{
   const old=await sql.get<AssignmentRow>('SELECT * FROM customer_assignments WHERE customer_id=? AND ended_at IS NULL ORDER BY id DESC LIMIT 1',[customerId]);
   if(old && Number(old.employee_id)===employeeId) return this.currentAssignment(customerId);
   if(old) await sql.run(`UPDATE customer_assignments SET ended_at=${NOW}, ended_by=? WHERE id=?`,[actor,old.id]);
   await sql.insert('INSERT INTO customer_assignments (customer_id,employee_id,assigned_by,note) VALUES (?,?,?,?)',[customerId,employeeId,actor,note]);
   await activity.log({subjectType:'customer',subjectId:customerId,actor,action:'customer_assigned',detail:{fromEmployeeId:old?.employee_id??null,toEmployeeId:employeeId,note}});
   return this.currentAssignment(customerId);
  });
 },
 async assignmentHistory(customerId:number) { const rows=await sql.all<AssignmentRow & {full_name:string}>('SELECT a.*,e.full_name FROM customer_assignments a LEFT JOIN employees e ON e.id=a.employee_id WHERE a.customer_id=? ORDER BY a.id DESC',[customerId]); return rows.map(r=>({id:Number(r.id),employeeId:Number(r.employee_id),employeeName:r.full_name,assignedBy:r.assigned_by,assignedAt:r.assigned_at,endedAt:r.ended_at,endedBy:r.ended_by,note:r.note})); },
 async createTask(input:{customerId:number;employeeId:number;title:string;description?:string|null;dueAt:string;priority:TaskPriority;category?:TaskCategory},actor:string) {
  const customer=await sql.get<{id:number}>('SELECT id FROM customers WHERE id=? AND status <> \'archived\'',[input.customerId]);
  const employee=await employees.getById(input.employeeId);
  if(!customer) throw new Error('CUSTOMER_NOT_FOUND'); if(!employee||employee.status!=='active') throw new Error('ACTIVE_EMPLOYEE_REQUIRED');
  const publicId=`tsk_${crypto.randomBytes(8).toString('hex')}`;
  const id=await sql.insert('INSERT INTO followup_tasks (public_id,customer_id,assigned_employee_id,title,description,due_at,priority,category,created_by) VALUES (?,?,?,?,?,?,?,?,?)',[publicId,input.customerId,input.employeeId,input.title,input.description??null,input.dueAt,input.priority,input.category||'general',actor]);
  await activity.log({subjectType:'customer',subjectId:input.customerId,actor,action:'followup_task_created',detail:{taskId:id,title:input.title,employeeId:input.employeeId,dueAt:input.dueAt,category:input.category||'general',priority:input.priority}});
  return this.getTask(id);
 },
 async getTask(id:number) { const r=await sql.get<TaskRow>(`${TASK_SELECT} WHERE t.id=?`,[id]); return r?taskShape(r):null; },
 async listTasks(filters:{employeeId?:number;customerId?:number;status?:TaskStatus;statuses?:TaskStatus[];category?:TaskCategory;priority?:TaskPriority;dueBefore?:string;dueAfter?:string;overdue?:boolean;search?:string;limit?:number;offset?:number}={}) {
  const where:string[]=['t.archived_at IS NULL']; const p:(string|number)[]=[];
  if(filters.employeeId){where.push('t.assigned_employee_id=?');p.push(filters.employeeId);}
  if(filters.customerId){where.push('t.customer_id=?');p.push(filters.customerId);}
  if(filters.status){where.push('t.status=?');p.push(filters.status);}
  if(filters.statuses && filters.statuses.length){where.push(`t.status IN (${filters.statuses.map(()=>'?').join(',')})`);p.push(...filters.statuses);}
  if(filters.category){where.push('t.category=?');p.push(filters.category);}
  if(filters.priority){where.push('t.priority=?');p.push(filters.priority);}
  if(filters.dueBefore){where.push('t.due_at <= ?');p.push(filters.dueBefore);}
  if(filters.dueAfter){where.push('t.due_at >= ?');p.push(filters.dueAfter);}
  if(filters.overdue){where.push(`t.status NOT IN ('completed','cancelled') AND t.due_at < ?`);p.push(new Date().toISOString());}
  if(filters.search){where.push('(LOWER(t.title) LIKE ? OR LOWER(COALESCE(t.description,\'\')) LIKE ? OR LOWER(c.name) LIKE ?)'); const q=`%${filters.search.toLowerCase()}%`; p.push(q,q,q);} 
  const limit=Math.min(Math.max(filters.limit??100,1),300); const offset=Math.max(filters.offset??0,0);
  p.push(limit, offset);
  const rows=await sql.all<TaskRow>(`${TASK_SELECT} WHERE ${where.join(' AND ')} ORDER BY CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.due_at ASC, t.id DESC LIMIT ? OFFSET ?`,p);
  return rows.map(taskShape);
 },
 async countTasks(filters:{employeeId?:number;customerId?:number;status?:TaskStatus;statuses?:TaskStatus[];category?:TaskCategory;priority?:TaskPriority;dueBefore?:string;dueAfter?:string;overdue?:boolean;search?:string}={}) {
  const where:string[]=['t.archived_at IS NULL']; const p:(string|number)[]=[];
  if(filters.employeeId){where.push('t.assigned_employee_id=?');p.push(filters.employeeId);} 
  if(filters.customerId){where.push('t.customer_id=?');p.push(filters.customerId);} 
  if(filters.status){where.push('t.status=?');p.push(filters.status);} 
  if(filters.statuses && filters.statuses.length){where.push(`t.status IN (${filters.statuses.map(()=>'?').join(',')})`);p.push(...filters.statuses);} 
  if(filters.category){where.push('t.category=?');p.push(filters.category);} 
  if(filters.priority){where.push('t.priority=?');p.push(filters.priority);} 
  if(filters.dueBefore){where.push('t.due_at <= ?');p.push(filters.dueBefore);} 
  if(filters.dueAfter){where.push('t.due_at >= ?');p.push(filters.dueAfter);} 
  if(filters.overdue){where.push(`t.status NOT IN ('completed','cancelled') AND t.due_at < ?`);p.push(new Date().toISOString());}
  if(filters.search){where.push('(LOWER(t.title) LIKE ? OR LOWER(COALESCE(t.description,\'\')) LIKE ? OR LOWER(c.name) LIKE ?)'); const q=`%${filters.search.toLowerCase()}%`; p.push(q,q,q);} 
  const row=await sql.get<{count:number}>(`SELECT COUNT(*) AS count FROM followup_tasks t JOIN customers c ON c.id=t.customer_id WHERE ${where.join(' AND ')}`,p);
  return Number(row?.count||0);
 },
 async summary(filters:{employeeId?:number}={}) {
  const now=new Date(); const start=new Date(now); start.setHours(0,0,0,0); const end=new Date(start); end.setDate(end.getDate()+1);
  const startIso=start.toISOString(); const endIso=end.toISOString(); const nowIso=now.toISOString();
  const baseWhere=['t.archived_at IS NULL']; const baseParams:(string|number)[]=[];
  if(filters.employeeId){baseWhere.push('t.assigned_employee_id=?'); baseParams.push(filters.employeeId);} 
  const where=baseWhere.join(' AND ');
  const row = await sql.get<{overdue:number;today:number;upcoming:number;in_progress:number;waiting_customer:number;waiting_bank:number;waiting_vehicle:number;completed:number;cancelled:number;open_total:number}>(`
    SELECT
      SUM(CASE WHEN t.status NOT IN ('completed','cancelled') AND t.due_at < ? THEN 1 ELSE 0 END) AS overdue,
      SUM(CASE WHEN t.status NOT IN ('completed','cancelled') AND t.due_at >= ? AND t.due_at < ? THEN 1 ELSE 0 END) AS today,
      SUM(CASE WHEN t.status NOT IN ('completed','cancelled') AND t.due_at >= ? THEN 1 ELSE 0 END) AS upcoming,
      SUM(CASE WHEN t.status='in_progress' THEN 1 ELSE 0 END) AS in_progress,
      SUM(CASE WHEN t.status='waiting_customer' THEN 1 ELSE 0 END) AS waiting_customer,
      SUM(CASE WHEN t.status='waiting_bank' THEN 1 ELSE 0 END) AS waiting_bank,
      SUM(CASE WHEN t.status='waiting_vehicle' THEN 1 ELSE 0 END) AS waiting_vehicle,
      SUM(CASE WHEN t.status='completed' THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN t.status='cancelled' THEN 1 ELSE 0 END) AS cancelled,
      SUM(CASE WHEN t.status NOT IN ('completed','cancelled') THEN 1 ELSE 0 END) AS open_total
    FROM followup_tasks t WHERE ${where}
  `,[nowIso,startIso,endIso,endIso,...baseParams]);
  return {
    overdue:Number(row?.overdue||0), today:Number(row?.today||0), upcoming:Number(row?.upcoming||0),
    inProgress:Number(row?.in_progress||0), waitingCustomer:Number(row?.waiting_customer||0), waitingBank:Number(row?.waiting_bank||0), waitingVehicle:Number(row?.waiting_vehicle||0),
    completed:Number(row?.completed||0), cancelled:Number(row?.cancelled||0), openTotal:Number(row?.open_total||0),
  };
 },
 async updateTaskStatus(id:number,status:TaskStatus,actor:string) { const old=await this.getTask(id); if(!old)return null; await sql.run(`UPDATE followup_tasks SET status=?, completed_at=${status==='completed'?NOW:'NULL'}, cancelled_at=${status==='cancelled'?NOW:'NULL'}, updated_at=${NOW} WHERE id=? AND archived_at IS NULL`,[status,id]); await activity.log({subjectType:'customer',subjectId:old.customerId,actor,action:'followup_task_status_changed',fromState:old.status,toState:status,detail:{taskId:id}}); return this.getTask(id); },
 async updateTask(id:number, patch:{title?:string;description?:string|null;dueAt?:string;priority?:TaskPriority;status?:TaskStatus;category?:TaskCategory;assignedEmployeeId?:number;outcome?:TaskOutcome|null;outcomeNote?:string|null}, actor:string) {
  const old=await this.getTask(id); if(!old) return null;
  if(patch.assignedEmployeeId && patch.assignedEmployeeId !== old.assignedEmployeeId){
    const employee=await employees.getById(patch.assignedEmployeeId); if(!employee || employee.status!=='active') throw new Error('ACTIVE_EMPLOYEE_REQUIRED');
  }
  const next = {
    title: patch.title ?? old.title,
    description: patch.description === undefined ? old.description : patch.description,
    dueAt: patch.dueAt ?? old.dueAt,
    priority: patch.priority ?? old.priority,
    status: patch.status ?? old.status,
    category: patch.category ?? old.category,
    assignedEmployeeId: patch.assignedEmployeeId ?? old.assignedEmployeeId,
    outcome: patch.outcome === undefined ? old.outcome : patch.outcome,
    outcomeNote: patch.outcomeNote === undefined ? old.outcomeNote : patch.outcomeNote,
  };
  await sql.run(`UPDATE followup_tasks SET title=?,description=?,due_at=?,priority=?,status=?,category=?,assigned_employee_id=?,outcome=?,outcome_note=?,completed_at=${next.status==='completed'?NOW:'NULL'},cancelled_at=${next.status==='cancelled'?NOW:'NULL'},updated_at=${NOW} WHERE id=? AND archived_at IS NULL`,
    [next.title,next.description,next.dueAt,next.priority,next.status,next.category,next.assignedEmployeeId,next.outcome,next.outcomeNote,id]);
  const changes:Record<string,{from:unknown;to:unknown}> = {};
  for (const key of ['title','description','dueAt','priority','status','category','assignedEmployeeId','outcome','outcomeNote'] as const) {
    if ((old as any)[key] !== (next as any)[key]) changes[key] = { from:(old as any)[key] ?? null, to:(next as any)[key] ?? null };
  }
  if (Object.keys(changes).length > 0) {
    await activity.log({subjectType:'customer',subjectId:old.customerId,actor,action:'followup_task_status_changed',fromState:old.status,toState:next.status,detail:{taskId:id,changes}});
  }
  if (next.assignedEmployeeId !== old.assignedEmployeeId) {
    await activity.log({subjectType:'customer',subjectId:old.customerId,actor,action:'followup_task_created',detail:{taskId:id,reassigned:true,fromEmployeeId:old.assignedEmployeeId,toEmployeeId:next.assignedEmployeeId}});
  }
  return this.getTask(id);
 },
 async dueForReminder(windowMinutes=15){
  // Due soon/now: due in next windowMinutes minutes, not completed/cancelled, reminder not sent.
  const now = new Date();
  const soon = new Date(now.getTime() + windowMinutes*60*1000);
  const rows = await sql.all<TaskRow>(`${TASK_SELECT} WHERE t.archived_at IS NULL AND t.status NOT IN ('completed','cancelled') AND t.reminder_due_sent_at IS NULL AND t.due_at <= ? AND t.due_at >= ? ORDER BY t.due_at ASC LIMIT 100`, [soon.toISOString(), new Date(now.getTime() - 24*60*60*1000).toISOString()]);
  return rows.map(taskShape);
 },
 async overdueForReminder(){
  const nowIso = new Date().toISOString();
  const rows = await sql.all<TaskRow>(`${TASK_SELECT} WHERE t.archived_at IS NULL AND t.status NOT IN ('completed','cancelled') AND t.reminder_overdue_sent_at IS NULL AND t.due_at < ? ORDER BY t.due_at ASC LIMIT 100`, [nowIso]);
  return rows.map(taskShape);
 },
 async markReminderSent(id:number, kind:'due'|'overdue'){
  const col = kind === 'due' ? 'reminder_due_sent_at' : 'reminder_overdue_sent_at';
  await sql.run(`UPDATE followup_tasks SET ${col}=${NOW}, updated_at=${NOW} WHERE id=? AND ${col} IS NULL`, [id]);
 },
};
