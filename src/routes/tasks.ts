import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireAdmin } from '../middleware/require-admin';
import { work, type TaskPriority, type TaskStatus } from '../db/work';
import { ValidationError, bodyOf, optionalText, rejectUnknownFields, requireText } from '../services/crm-validation';

export const tasksRouter = Router();
const priorities:TaskPriority[]=['low','normal','high','urgent'];
const statuses:TaskStatus[]=['open','in_progress','completed','cancelled'];
function handle(fn:(req:Request,res:Response)=>Promise<void>){return async(req:Request,res:Response,next:NextFunction)=>{try{await fn(req,res);}catch(e){if(e instanceof ValidationError)return void res.status(400).json({error:e.message,field:e.field});next(e);}};}
function id(v:unknown){const n=Number(v);return Number.isSafeInteger(n)&&n>0?n:null;}
function actor(req:Request){const s=(req as any).session||{};return s.isAdmin?'admin':`employee:${s.employeeId}`;}
function session(req:Request){return (req as any).session||{};}
tasksRouter.get('/',requireAdmin,handle(async(req,res)=>{
 const s=session(req); const customerId=req.query.customerId===undefined?undefined:id(req.query.customerId); if(req.query.customerId!==undefined&&!customerId)return void res.status(400).json({error:'Invalid customer id'});
 const status=req.query.status===undefined?undefined:String(req.query.status) as TaskStatus; if(status&&!statuses.includes(status))return void res.status(400).json({error:'Invalid task status'});
 const employeeId=s.isAdmin?(req.query.employeeId===undefined?undefined:id(req.query.employeeId)):Number(s.employeeId);
 res.json({tasks:await work.listTasks({employeeId: employeeId as any,customerId,status} as any)});
}));
tasksRouter.post('/',requireAdmin,handle(async(req,res)=>{
 const s=session(req), body=bodyOf(req.body); rejectUnknownFields(body,['customerId','employeeId','title','description','dueAt','priority']);
 const customerId=id(body.customerId); const employeeId=s.isAdmin?id(body.employeeId):Number(s.employeeId);
 if(!customerId||!employeeId)throw new ValidationError('Valid customer and employee are required');
 if(!s.isAdmin){const assignment=await work.currentAssignment(customerId);if(!assignment||assignment.employeeId!==Number(s.employeeId))return void res.status(403).json({error:'You can only create tasks for customers assigned to you'}); }
 const title=requireText(body.title,'title',180); const dueAt=requireText(body.dueAt,'dueAt',40); if(Number.isNaN(Date.parse(dueAt)))throw new ValidationError('A valid due date is required','dueAt');
 const priority=(body.priority??'normal') as TaskPriority; if(!priorities.includes(priority))throw new ValidationError('Invalid priority','priority');
 try{const task=await work.createTask({customerId,employeeId,title,description:optionalText(body.description,'description',2000),dueAt,priority},actor(req));res.status(201).json({task});}
 catch(e){if(e instanceof Error&&e.message==='CUSTOMER_NOT_FOUND')return void res.status(404).json({error:'Customer not found'});if(e instanceof Error&&e.message==='ACTIVE_EMPLOYEE_REQUIRED')return void res.status(400).json({error:'An active employee is required'});throw e;}
}));
tasksRouter.patch('/:id/status',requireAdmin,handle(async(req,res)=>{
 const taskId=id(req.params.id); if(!taskId)return void res.status(400).json({error:'Invalid task id'});
 const body=bodyOf(req.body); rejectUnknownFields(body,['status']); const status=body.status as TaskStatus; if(!statuses.includes(status))throw new ValidationError('Valid task status is required','status');
 const s=session(req), existing=await work.getTask(taskId); if(!existing)return void res.status(404).json({error:'Task not found'});
 if(!s.isAdmin&&existing.assignedEmployeeId!==Number(s.employeeId))return void res.status(403).json({error:'You can only update tasks assigned to you'});
 res.json({task:await work.updateTaskStatus(taskId,status,actor(req))});
}));
