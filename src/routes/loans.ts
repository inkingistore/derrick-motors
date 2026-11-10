import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireAdmin } from '../middleware/require-admin';
import { sql } from '../db/connection';
import { activity } from '../db/activity';
import { newPublicId } from '../services/crm-identity';
import { bodyOf, optionalText, rejectUnknownFields, requireText, ValidationError } from '../services/crm-validation';

export const loansRouter = Router();
const STATUSES = ['draft','submitted','under_review','approved','rejected','disbursed','withdrawn'] as const;
type LoanStatus = typeof STATUSES[number];
function handle(fn:(req:Request,res:Response)=>Promise<void>){return async(req:Request,res:Response,next:NextFunction)=>{try{await fn(req,res);}catch(e){if(e instanceof ValidationError)return void res.status(400).json({error:e.message,field:e.field});next(e);}};}
function positiveInt(v:unknown, field:string, allowZero=false):number { const n=Number(v); if(!Number.isSafeInteger(n)||(allowZero?n<0:n<=0)) throw new ValidationError(`${field} must be a ${allowZero?'non-negative':'positive'} whole number`,field); return n; }
function actor(req:Request){const s=(req as any).session||{};return s.isAdmin?'admin':`employee:${s.employeeId}`;}
function isOwner(req:Request){return Boolean((req as any).session?.isAdmin);}

loansRouter.get('/',requireAdmin,handle(async(req,res)=>{
 if(!isOwner(req))return void res.status(403).json({error:'Owner access required until employee loan permissions are configured'});
 const status=req.query.status==null?null:String(req.query.status);
 if(status&&!STATUSES.includes(status as LoanStatus))throw new ValidationError('Invalid loan status','status');
 const rows=await sql.all(`SELECT l.*,c.name customer_name,c.phone customer_phone,e.full_name employee_name FROM loan_applications l JOIN customers c ON c.id=l.customer_id LEFT JOIN employees e ON e.id=l.assigned_employee_id WHERE l.archived_at IS NULL ${status?'AND l.status=?':''} ORDER BY COALESCE(l.next_followup_at,l.created_at) ASC`,status?[status]:[]);
 res.json({loans:rows});
}));

loansRouter.post('/',requireAdmin,handle(async(req,res)=>{
 if(!isOwner(req))return void res.status(403).json({error:'Only the owner can create loan applications'});
 const b=bodyOf(req.body); rejectUnknownFields(b,['customerId','vehicleDescription','bankName','bankContactName','bankContactPhone','requestedAmountRwf','depositAmountRwf','termMonths','nextFollowupAt','assignedEmployeeId','notes']);
 const customerId=positiveInt(b.customerId,'customerId');
 const customer=await sql.get<any>('SELECT id,source_review_status FROM customers WHERE id=? AND archived_at IS NULL',[customerId]);
 if(!customer)return void res.status(404).json({error:'Customer not found'});
 const requested=positiveInt(b.requestedAmountRwf,'requestedAmountRwf');
 const deposit=b.depositAmountRwf==null||b.depositAmountRwf===''?null:positiveInt(b.depositAmountRwf,'depositAmountRwf',true);
 const term=b.termMonths==null||b.termMonths===''?null:positiveInt(b.termMonths,'termMonths');
 const follow=optionalText(b.nextFollowupAt,'nextFollowupAt',40); if(follow&&Number.isNaN(Date.parse(follow)))throw new ValidationError('Invalid follow-up date','nextFollowupAt');
 const assigned=b.assignedEmployeeId==null||b.assignedEmployeeId===''?null:positiveInt(b.assignedEmployeeId,'assignedEmployeeId');
 if(assigned){const emp=await sql.get<any>('SELECT id FROM employees WHERE id=? AND status=?',[assigned,'active']);if(!emp)throw new ValidationError('Assigned employee must be active','assignedEmployeeId');}
 const id=await sql.insert(`INSERT INTO loan_applications(public_id,customer_id,vehicle_description,bank_name,bank_contact_name,bank_contact_phone,requested_amount_rwf,deposit_amount_rwf,term_months,next_followup_at,assigned_employee_id,notes,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,[newPublicId('loan'),customerId,requireText(b.vehicleDescription,'vehicleDescription',300),requireText(b.bankName,'bankName',160),optionalText(b.bankContactName,'bankContactName',160),optionalText(b.bankContactPhone,'bankContactPhone',40),requested,deposit,term,follow,assigned,optionalText(b.notes,'notes',3000),actor(req)]);
 await activity.log({subjectType:'customer',subjectId:customerId,actor:actor(req),action:'loan_application_created' as any,toState:'draft',detail:{loanId:id,bankName:b.bankName,requestedAmountRwf:requested}});
 res.status(201).json({loan:await sql.get('SELECT * FROM loan_applications WHERE id=?',[id])});
}));

loansRouter.patch('/:id/status',requireAdmin,handle(async(req,res)=>{
 if(!isOwner(req))return void res.status(403).json({error:'Only the owner can manage loan applications'});
 const id=positiveInt(req.params.id,'id'); const b=bodyOf(req.body); rejectUnknownFields(b,['status','approvedAmountRwf','rejectionReason','submittedAt','notes']);
 const status=requireText(b.status,'status',30) as LoanStatus; if(!STATUSES.includes(status))throw new ValidationError('Invalid loan status','status');
 if(['approved','rejected','disbursed'].includes(status)&&!isOwner(req))return void res.status(403).json({error:'Only the owner can confirm a bank decision or disbursement'});
 const current=await sql.get<any>('SELECT * FROM loan_applications WHERE id=? AND archived_at IS NULL',[id]); if(!current)return void res.status(404).json({error:'Loan application not found'});
 const approved=b.approvedAmountRwf==null||b.approvedAmountRwf===''?current.approved_amount_rwf:positiveInt(b.approvedAmountRwf,'approvedAmountRwf',true);
 const reason=optionalText(b.rejectionReason,'rejectionReason',1000);
 if(status==='approved'&&approved==null)throw new ValidationError('Approved amount is required for an approval','approvedAmountRwf');
 if(status==='rejected'&&!reason)throw new ValidationError('Record the bank rejection reason','rejectionReason');
 const now=new Date().toISOString();
 await sql.run(`UPDATE loan_applications SET status=?,approved_amount_rwf=?,rejection_reason=?,submitted_at=CASE WHEN ?='submitted' THEN COALESCE(?,?) ELSE submitted_at END,decision_at=CASE WHEN ? IN ('approved','rejected') THEN ? ELSE decision_at END,notes=COALESCE(?,notes),updated_at=datetime('now') WHERE id=?`,[status,approved,reason,status,optionalText(b.submittedAt,'submittedAt',40),now,status,now,optionalText(b.notes,'notes',3000),id]);
 await activity.log({subjectType:'customer',subjectId:Number(current.customer_id),actor:actor(req),action:'loan_status_changed' as any,fromState:current.status,toState:status,detail:{loanId:id,approvedAmountRwf:approved,rejectionReason:reason}});
 res.json({loan:await sql.get('SELECT * FROM loan_applications WHERE id=?',[id])});
}));

loansRouter.post('/:id/documents',requireAdmin,handle(async(req,res)=>{
 if(!isOwner(req))return void res.status(403).json({error:'Only the owner can manage loan documents'});
 const id=positiveInt(req.params.id,'id'); const b=bodyOf(req.body); rejectUnknownFields(b,['documentType','storageKey','status','notes']);
 const loan=await sql.get<any>('SELECT id FROM loan_applications WHERE id=? AND archived_at IS NULL',[id]);if(!loan)return void res.status(404).json({error:'Loan application not found'});
 const type=requireText(b.documentType,'documentType',100);const status=(b.status??'requested') as string;if(!['requested','received','verified','rejected'].includes(status))throw new ValidationError('Invalid document status','status');
 const key=optionalText(b.storageKey,'storageKey',500);if(key&&(/(^|\/)\.\.(\/|$)/.test(key)||key.startsWith('/')))throw new ValidationError('Storage key must be a private bucket-relative key','storageKey');
 const docId=await sql.insert(`INSERT INTO loan_documents(loan_id,document_type,storage_key,status,received_at,notes,created_by) VALUES(?,?,?,?,?,?,?)`,[id,type,key,status,status==='received'||status==='verified'?new Date().toISOString():null,optionalText(b.notes,'notes',1000),actor(req)]);
 res.status(201).json({document:await sql.get('SELECT id,loan_id,document_type,status,received_at,notes,created_at FROM loan_documents WHERE id=?',[docId])});
}));
