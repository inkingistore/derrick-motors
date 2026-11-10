import crypto from 'node:crypto';
import { sql } from './connection';
import { activity } from './activity';
import { employees } from './employees';

export type TaskPriority = 'low' | 'normal' | 'high' | 'urgent';
export type TaskStatus = 'open' | 'in_progress' | 'completed' | 'cancelled';
interface AssignmentRow { id:number; customer_id:number; employee_id:number; assigned_by:string; assigned_at:string; ended_at:string|null; ended_by:string|null; note:string|null; full_name?:string; email?:string; }
interface TaskRow { id:number; public_id:string; customer_id:number; assigned_employee_id:number; title:string; description:string|null; due_at:string; priority:string; status:string; created_by:string; created_at:string; updated_at:string; completed_at:string|null; customer_name?:string; employee_name?:string; }
const NOW = sql.nowExpr;
const taskShape = (r:TaskRow) => ({id:Number(r.id),publicId:r.public_id,customerId:Number(r.customer_id),assignedEmployeeId:Number(r.assigned_employee_id),title:r.title,description:r.description,dueAt:r.due_at,priority:r.priority as TaskPriority,status:r.status as TaskStatus,createdBy:r.created_by,createdAt:r.created_at,updatedAt:r.updated_at,completedAt:r.completed_at,customerName:r.customer_name,employeeName:r.employee_name});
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
 async createTask(input:{customerId:number;employeeId:number;title:string;description?:string|null;dueAt:string;priority:TaskPriority},actor:string) {
  const customer=await sql.get<{id:number}>('SELECT id FROM customers WHERE id=? AND status <> \'archived\'',[input.customerId]);
  const employee=await employees.getById(input.employeeId);
  if(!customer) throw new Error('CUSTOMER_NOT_FOUND'); if(!employee||employee.status!=='active') throw new Error('ACTIVE_EMPLOYEE_REQUIRED');
  const publicId=`tsk_${crypto.randomBytes(8).toString('hex')}`;
  const id=await sql.insert('INSERT INTO followup_tasks (public_id,customer_id,assigned_employee_id,title,description,due_at,priority,created_by) VALUES (?,?,?,?,?,?,?,?)',[publicId,input.customerId,input.employeeId,input.title,input.description??null,input.dueAt,input.priority,actor]);
  await activity.log({subjectType:'customer',subjectId:input.customerId,actor,action:'followup_task_created',detail:{taskId:id,title:input.title,employeeId:input.employeeId,dueAt:input.dueAt}});
  return this.getTask(id);
 },
 async getTask(id:number) { const r=await sql.get<TaskRow>(`SELECT t.*,c.name AS customer_name,e.full_name AS employee_name FROM followup_tasks t JOIN customers c ON c.id=t.customer_id JOIN employees e ON e.id=t.assigned_employee_id WHERE t.id=?`,[id]); return r?taskShape(r):null; },
 async listTasks(filters:{employeeId?:number;customerId?:number;status?:TaskStatus;limit?:number}={}) {
  const where:string[]=['t.archived_at IS NULL']; const p:(string|number)[]=[];
  if(filters.employeeId){where.push('t.assigned_employee_id=?');p.push(filters.employeeId);} if(filters.customerId){where.push('t.customer_id=?');p.push(filters.customerId);} if(filters.status){where.push('t.status=?');p.push(filters.status);} p.push(Math.min(Math.max(filters.limit??100,1),300));
  const rows=await sql.all<TaskRow>(`SELECT t.*,c.name AS customer_name,e.full_name AS employee_name FROM followup_tasks t JOIN customers c ON c.id=t.customer_id JOIN employees e ON e.id=t.assigned_employee_id WHERE ${where.join(' AND ')} ORDER BY CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.due_at ASC LIMIT ?`,p); return rows.map(taskShape);
 },
 async updateTaskStatus(id:number,status:TaskStatus,actor:string) { const old=await this.getTask(id); if(!old)return null; await sql.run(`UPDATE followup_tasks SET status=?, completed_at=${status==='completed'?NOW:'NULL'}, updated_at=${NOW} WHERE id=? AND archived_at IS NULL`,[status,id]); await activity.log({subjectType:'customer',subjectId:old.customerId,actor,action:'followup_task_status_changed',fromState:old.status,toState:status,detail:{taskId:id}}); return this.getTask(id); }
};
