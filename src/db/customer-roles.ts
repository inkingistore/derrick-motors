import { sql } from './connection';

export const customerRoles = {
  async grant(customerId: number, role: string, grantedBy: string) {
    const existing = await sql.get<{ id: number }>('SELECT id FROM customer_roles WHERE customer_id=? AND role=?', [customerId, role]);
    if (existing) return existing.id;
    return sql.insert('INSERT INTO customer_roles (customer_id, role, granted_by) VALUES (?,?,?)', [customerId, role, grantedBy]);
  },
  async listForCustomer(customerId: number) {
    return sql.all<{ role: string; granted_by: string | null; granted_at: string }>('SELECT role, granted_by, granted_at FROM customer_roles WHERE customer_id=?', [customerId]);
  },
  async hasRole(customerId: number, role: string) {
    const row = await sql.get<{ id: number }>('SELECT id FROM customer_roles WHERE customer_id=? AND role=?', [customerId, role]);
    return Boolean(row);
  },
};
