import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { sql } from './connection';
import { EMPLOYEE_ROLES, type EmployeeRole } from '../services/employee-access';

const scrypt = promisify(crypto.scrypt);
const NOW = sql.nowExpr;
export interface Employee { id: number; publicId: string; fullName: string; email: string; phone: string | null; role: EmployeeRole; status: 'active' | 'disabled'; createdAt: string; updatedAt: string; }
interface EmployeeRow { id:number; public_id:string; full_name:string; email:string; phone:string|null; role:string; status:string; password_hash:string; auth_version:number; created_at:string; updated_at:string; }
function safe(row: EmployeeRow): Employee { return { id:Number(row.id), publicId:row.public_id, fullName:row.full_name, email:row.email, phone:row.phone, role:row.role as EmployeeRole, status:row.status as 'active'|'disabled', createdAt:row.created_at, updatedAt:row.updated_at }; }
export async function hashPassword(password: string): Promise<string> { const salt=crypto.randomBytes(16); const key=await scrypt(password,salt,64) as Buffer; return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`; }
export async function verifyPassword(password:string, encoded:string):Promise<boolean> { try { const [kind,saltHex,keyHex]=encoded.split('$'); if(kind!=='scrypt'||!saltHex||!keyHex)return false; const expected=Buffer.from(keyHex,'hex'); const actual=await scrypt(password,Buffer.from(saltHex,'hex'),expected.length) as Buffer; return actual.length===expected.length&&crypto.timingSafeEqual(actual,expected); } catch { return false; } }
export const employees = {
 async list():Promise<Employee[]> { const rows=await sql.all<EmployeeRow>(`SELECT * FROM employees WHERE status <> 'archived' ORDER BY LOWER(full_name)`); return rows.map(safe); },
 async getById(id:number):Promise<Employee|null> { const row=await sql.get<EmployeeRow>('SELECT * FROM employees WHERE id=?',[id]); return row?safe(row):null; },
 async create(input:{fullName:string;email:string;phone?:string|null;role:EmployeeRole;password:string}):Promise<Employee> { const hash=await hashPassword(input.password); const publicId=`emp_${crypto.randomBytes(9).toString('hex')}`; const id=await sql.insert(`INSERT INTO employees (public_id,full_name,email,phone,role,password_hash) VALUES (?,?,?,?,?,?)`,[publicId,input.fullName.trim(),input.email.trim().toLowerCase(),input.phone??null,input.role,hash]); const row=await sql.get<EmployeeRow>('SELECT * FROM employees WHERE id = ?',[id]); if(!row)throw new Error('Employee was not persisted'); return safe(row); },
 async authenticate(email:string,password:string):Promise<(Employee & {authVersion:number})|null> { const row=await sql.get<EmployeeRow>(`SELECT * FROM employees WHERE email = ? AND status = 'active'`,[email.trim().toLowerCase()]); if(!row||!(await verifyPassword(password,row.password_hash)))return null; return {...safe(row),authVersion:Number(row.auth_version)}; },
 async sessionIsValid(id:number,authVersion:number):Promise<boolean> { const row=await sql.get<{status:string;auth_version:number}>('SELECT status,auth_version FROM employees WHERE id = ?',[id]); return !!row&&row.status==='active'&&Number(row.auth_version)===authVersion; },
 async setStatus(id:number,status:'active'|'disabled'):Promise<Employee|null> { await sql.run(`UPDATE employees SET status = ?, auth_version = auth_version + 1, updated_at = ${NOW} WHERE id = ?`,[status,id]); const row=await sql.get<EmployeeRow>('SELECT * FROM employees WHERE id = ?',[id]); return row?safe(row):null; },
 async resetPassword(id:number,password:string):Promise<boolean> { const hash=await hashPassword(password); const result=await sql.run(`UPDATE employees SET password_hash = ?, auth_version = auth_version + 1, updated_at = ${NOW} WHERE id = ?`,[hash,id]); return result.changes>0; },
};
