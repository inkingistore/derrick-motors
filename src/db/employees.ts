import crypto from 'crypto';
import { promisify } from 'util';
import { sql } from './connection';
import { EMPLOYEE_ROLES, PERMISSION_KEYS, ROLE_META, hasPermission as roleHasPermission, roleDefaultPermissions, type EmployeeRole, type EmployeeStatus } from '../services/employee-access';
const scrypt = promisify(crypto.scrypt);
const NOW = sql.nowExpr;

export interface Employee {
  id: number; publicId: string; fullName: string; email: string; phone: string | null;
  role: EmployeeRole; status: EmployeeStatus; department: string | null; position: string | null;
  profileImagePath: string | null; responsibilities: string | null;
  createdAt: string; updatedAt: string; suspendedAt: string | null; lastLoginAt: string | null; archivedAt: string | null;
}
interface EmployeeRow {
  id:number; public_id:string; full_name:string; email:string; phone:string|null; role:string; status:string;
  password_hash:string; auth_version:number; created_at:string; updated_at:string;
  department?:string|null; position?:string|null; profile_image_path?:string|null; responsibilities?:string|null;
  suspended_at?:string|null; last_login_at?:string|null; archived_at?:string|null;
}

function safe(row: EmployeeRow): Employee {
  const role = (EMPLOYEE_ROLES.includes(row.role as EmployeeRole) ? row.role : 'viewer') as EmployeeRole;
  const status = (['active','suspended','disabled','archived'].includes(row.status) ? row.status : 'disabled') as EmployeeStatus;
  const meta = ROLE_META[role];
  return {
    id:Number(row.id), publicId:row.public_id, fullName:row.full_name, email:row.email, phone:row.phone ?? null,
    role, status,
    department: row.department ?? meta.department,
    position: row.position ?? meta.defaultPosition,
    profileImagePath: row.profile_image_path ?? null,
    responsibilities: row.responsibilities ?? null,
    createdAt:row.created_at, updatedAt:row.updated_at,
    suspendedAt: row.suspended_at ?? null,
    lastLoginAt: row.last_login_at ?? null,
    archivedAt: row.archived_at ?? null,
  };
}

export async function hashPassword(password: string): Promise<string> { const salt=crypto.randomBytes(16); const key=await scrypt(password,salt,64) as Buffer; return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`; }
export async function verifyPassword(password:string, encoded:string):Promise<boolean> { try { const [kind,saltHex,keyHex]=encoded.split('$'); if(kind!=='scrypt'||!saltHex||!keyHex)return false; const expected=Buffer.from(keyHex,'hex'); const actual=await scrypt(password,Buffer.from(saltHex,'hex'),expected.length) as Buffer; return expected.length===actual.length && crypto.timingSafeEqual(expected,actual); } catch { return false; } }

async function getPermissionOverrides(employeeId: number): Promise<Record<string, boolean>> {
  const rows = await sql.all<{permission:string;allowed:number|boolean}>(`SELECT permission, allowed FROM employee_permission_overrides WHERE employee_id = ?`, [employeeId]).catch(() => []);
  const out: Record<string, boolean> = {};
  for (const r of rows) out[String(r.permission)] = r.allowed === true || Number(r.allowed) === 1;
  return out;
}

export const employees = {
  async list():Promise<Employee[]> {
    const rows=await sql.all<EmployeeRow>(`SELECT * FROM employees WHERE status <> 'archived' ORDER BY LOWER(full_name)`);
    return rows.map(safe);
  },
  async getById(id:number):Promise<Employee|null> { const row=await sql.get<EmployeeRow>('SELECT * FROM employees WHERE id=?',[id]); return row?safe(row):null; },
  async getByPublicId(publicId:string):Promise<Employee|null> { const row=await sql.get<EmployeeRow>('SELECT * FROM employees WHERE public_id=?',[publicId]); return row?safe(row):null; },
  async create(input:{fullName:string;email:string;phone?:string|null;role:EmployeeRole;password:string;department?:string|null;position?:string|null;responsibilities?:string|null;profileImagePath?:string|null}):Promise<Employee> {
    const hash=await hashPassword(input.password);
    const publicId=`emp_${crypto.randomBytes(9).toString('hex')}`;
    const meta = ROLE_META[input.role];
    const id=await sql.insert(`INSERT INTO employees (public_id, full_name, email, phone, role, password_hash, status, department, position, responsibilities, profile_image_path) VALUES (?,?,?,?,?,?, 'active', ?, ?, ?, ?)`, [publicId, input.fullName.trim(), input.email.trim().toLowerCase(), input.phone?.trim()||null, input.role, hash, input.department?.trim() || meta.department, input.position?.trim() || meta.defaultPosition, input.responsibilities?.trim() || null, input.profileImagePath?.trim() || null]);
    return (await this.getById(Number(id)))!;
  },
  async update(id:number, input:{fullName?:string;email?:string;phone?:string|null;role?:EmployeeRole;department?:string|null;position?:string|null;responsibilities?:string|null;profileImagePath?:string|null;status?:EmployeeStatus}):Promise<Employee|null> {
    const existing = await this.getById(id);
    if (!existing) return null;
    const role = input.role ?? existing.role;
    const meta = ROLE_META[role];
    const status = input.status ?? existing.status;
    const archivedAt = status === 'archived' ? (existing.archivedAt || new Date().toISOString()) : null;
    const suspendedAt = status === 'suspended' ? (existing.suspendedAt || new Date().toISOString()) : (status === 'active' ? null : existing.suspendedAt);
    await sql.run(`UPDATE employees SET full_name=?, email=?, phone=?, role=?, department=?, position=?, responsibilities=?, profile_image_path=?, status=?, archived_at=?, suspended_at=?, updated_at=${NOW} WHERE id=?`, [
      (input.fullName ?? existing.fullName).trim(),
      (input.email ?? existing.email).trim().toLowerCase(),
      input.phone === undefined ? existing.phone : (input.phone?.trim() || null),
      role,
      input.department === undefined ? existing.department : (input.department?.trim() || meta.department),
      input.position === undefined ? existing.position : (input.position?.trim() || meta.defaultPosition),
      input.responsibilities === undefined ? existing.responsibilities : (input.responsibilities?.trim() || null),
      input.profileImagePath === undefined ? existing.profileImagePath : (input.profileImagePath?.trim() || null),
      status,
      archivedAt,
      suspendedAt,
      id,
    ]);
    // status/role changes invalidate sessions
    if (status !== existing.status || role !== existing.role) {
      await sql.run(`UPDATE employees SET auth_version = auth_version + 1 WHERE id=?`, [id]).catch(() => undefined);
    }
    return this.getById(id);
  },
  async authenticate(email:string,password:string):Promise<(Employee & {authVersion:number})|null> {
    const row=await sql.get<EmployeeRow>(`SELECT * FROM employees WHERE email = ? AND status = 'active'`,[email.trim().toLowerCase()]);
    if(!row || !(await verifyPassword(password,row.password_hash))) return null;
    await sql.run(`UPDATE employees SET last_login_at = ${NOW}, updated_at = ${NOW} WHERE id=?`, [row.id]).catch(() => undefined);
    return { ...safe(row), authVersion:Number(row.auth_version)};
  },
  async sessionIsValid(id:number,authVersion:number):Promise<boolean> {
    const row=await sql.get<{status:string;auth_version:number}>('SELECT status,auth_version FROM employees WHERE id = ?',[id]);
    return !!row&&row.status==='active'&&Number(row.auth_version)===authVersion;
  },
  async setStatus(id:number,status:EmployeeStatus):Promise<Employee|null> {
    const existing = await this.getById(id);
    if (!existing) return null;
    return this.update(id, { status });
  },
  async resetPassword(id:number,password:string):Promise<boolean> {
    const hash=await hashPassword(password);
    const result=await sql.run(`UPDATE employees SET password_hash = ?, auth_version = auth_version + 1, updated_at = ${NOW} WHERE id = ?`,[hash,id]);
    return result.changes>0;
  },
  async archive(id:number, _actor?: string):Promise<boolean> {
    const result = await sql.run(`UPDATE employees SET status='archived', archived_at=COALESCE(archived_at, ${NOW}), auth_version = auth_version + 1, updated_at=${NOW} WHERE id=?`, [id]);
    return result.changes>0;
  },
  async referenceSummary(id:number): Promise<{total:number; refs: Record<string, number>}> {
    const checks: Array<[string, string, any[]]> = [
      ['customer_source', 'SELECT COUNT(*) AS c FROM customers WHERE original_source_seller_employee_id = ?', [id]],
      ['customer_owner', 'SELECT COUNT(*) AS c FROM customers WHERE current_relationship_owner_employee_id = ?', [id]],
      ['customer_assignments', 'SELECT COUNT(*) AS c FROM customer_assignments WHERE employee_id = ?', [id]],
      ['tasks', 'SELECT COUNT(*) AS c FROM followup_tasks WHERE assigned_employee_id = ? OR created_by_employee_id = ?', [id, id]],
      ['notifications', 'SELECT COUNT(*) AS c FROM employee_notification_preferences WHERE employee_id = ?', [id]],
      ['whatsapp_numbers', 'SELECT COUNT(*) AS c FROM employee_whatsapp_numbers WHERE employee_id = ?', [id]],
      ['finance_deals', 'SELECT COUNT(*) AS c FROM finance_deals WHERE assigned_employee_id = ?', [id]],
      ['owner_approvals', 'SELECT COUNT(*) AS c FROM owner_approval_actions WHERE employee_id = ?', [id]],
    ];
    const refs: Record<string, number> = {};
    let total = 0;
    for (const [name, q, params] of checks) {
      try {
        const row = await sql.get<{c:number| string}>(q, params);
        const n = Number((row as any)?.c || 0);
        if (n > 0) { refs[name] = n; total += n; }
      } catch { /* table may not exist in some envs; ignore */ }
    }
    return { total, refs };
  },
  async deleteIfUnreferenced(id:number): Promise<{deleted:boolean; reason?:string; refs?:Record<string, number>}> {
    const existing = await this.getById(id);
    if (!existing) return { deleted:false, reason:'not_found' };
    const summary = await this.referenceSummary(id);
    if (summary.total > 0) return { deleted:false, reason:'referenced', refs: summary.refs };
    await sql.run(`DELETE FROM employee_permission_overrides WHERE employee_id=?`, [id]).catch(() => undefined);
    await sql.run(`DELETE FROM employee_notification_preferences WHERE employee_id=?`, [id]).catch(() => undefined);
    await sql.run(`DELETE FROM employee_notification_whatsapp_deliveries WHERE employee_id=?`, [id]).catch(() => undefined);
    const result = await sql.run(`DELETE FROM employees WHERE id=?`, [id]);
    return { deleted: result.changes > 0 };
  },
  async getPermissionOverrides(employeeId:number): Promise<Record<string, boolean>> { return getPermissionOverrides(employeeId); },
  async setPermissionOverride(employeeId:number, permission:string, allowed:boolean|null, actor?:string): Promise<void> {
    if (!PERMISSION_KEYS.includes(permission)) throw new Error('INVALID_PERMISSION');
    if (allowed === null) {
      await sql.run(`DELETE FROM employee_permission_overrides WHERE employee_id=? AND permission=?`, [employeeId, permission]);
      return;
    }
    const existing = await sql.get<{id:number}>(`SELECT id FROM employee_permission_overrides WHERE employee_id=? AND permission=?`, [employeeId, permission]);
    if (existing) {
      await sql.run(`UPDATE employee_permission_overrides SET allowed=?, updated_at=${NOW}, created_by=? WHERE id=?`, [allowed ? 1 : 0, actor ?? null, existing.id]);
    } else {
      await sql.run(`INSERT INTO employee_permission_overrides (employee_id, permission, allowed, created_by) VALUES (?,?,?,?)`, [employeeId, permission, allowed ? 1 : 0, actor ?? null]);
    }
  },
  async replacePermissionOverrides(employeeId:number, overrides: Record<string, boolean | null>, actor?:string): Promise<void> {
    for (const key of Object.keys(overrides)) {
      if (!PERMISSION_KEYS.includes(key)) throw new Error('INVALID_PERMISSION');
    }
    await sql.run(`DELETE FROM employee_permission_overrides WHERE employee_id=?`, [employeeId]);
    for (const [permission, allowed] of Object.entries(overrides)) {
      if (allowed === null || allowed === undefined) continue;
      await sql.run(`INSERT INTO employee_permission_overrides (employee_id, permission, allowed, created_by) VALUES (?,?,?,?)`, [employeeId, permission, allowed ? 1 : 0, actor ?? null]);
    }
  },
  async effectivePermissions(employee: Pick<Employee,'id'|'role'>): Promise<string[]> {
    const defaults = new Set(roleDefaultPermissions(employee.role));
    const overrides = await getPermissionOverrides(employee.id);
    for (const [perm, allowed] of Object.entries(overrides)) {
      if (allowed) defaults.add(perm); else defaults.delete(perm);
    }
    return [...defaults];
  },
  async hasPermission(employee: Pick<Employee,'id'|'role'>, permission: string): Promise<boolean> {
    const overrides = await getPermissionOverrides(employee.id);
    if (Object.prototype.hasOwnProperty.call(overrides, permission)) return !!overrides[permission];
    return roleHasPermission(employee.role, permission);
  },
};
