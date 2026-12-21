export const EMPLOYEE_ROLES = ['sales', 'finance', 'operations', 'support', 'viewer'] as const;
export type EmployeeRole = (typeof EMPLOYEE_ROLES)[number];

export const ROLE_PERMISSIONS: Record<EmployeeRole, string[]> = {
  sales: ['customers.read', 'customers.write', 'tasks.read', 'tasks.write', 'leads.read', 'leads.write', 'whatsapp.read', 'whatsapp.write', 'cars.read', 'vehicle-requests.read', 'vehicle-requests.write', 'notifications.read', 'notifications.write'],
  finance: ['customers.read', 'finance.read', 'finance.write', 'tasks.read', 'tasks.write', 'loans.read', 'loans.write', 'reports.read', 'contracts.read', 'contracts.write', 'notifications.read', 'notifications.write'],
  operations: ['customers.read', 'crm.read', 'crm.write', 'tasks.read', 'tasks.write', 'whatsapp.read', 'whatsapp.write', 'charging.read', 'charging.write', 'discovery.read', 'discovery.write', 'showroom.read', 'showroom.write', 'notifications.read', 'notifications.write'],
  // Phase 2: support can read the central WhatsApp inbox (server-side redaction
  // and route scoping enforce no sales/private fields and no mutations).
  support: ['whatsapp.read', 'notifications.read', 'notifications.write'],
  viewer: ['reports.read', 'notifications.read', 'notifications.write'],
};

export function hasPermission(role: string, permission: string): boolean {
  return EMPLOYEE_ROLES.includes(role as EmployeeRole) && ROLE_PERMISSIONS[role as EmployeeRole].includes(permission);
}
