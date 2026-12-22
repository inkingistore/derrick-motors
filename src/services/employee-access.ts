export const EMPLOYEE_ROLES = ['sales', 'finance', 'operations', 'support', 'viewer', 'manager', 'finance_operations'] as const;
export type EmployeeRole = (typeof EMPLOYEE_ROLES)[number];

export const DEPARTMENTS = ['Management', 'Sales', 'Finance', 'Operations', 'Finance & Operations', 'Support'] as const;
export type EmployeeDepartment = (typeof DEPARTMENTS)[number];

export const EMPLOYEE_STATUSES = ['active', 'suspended', 'disabled', 'archived'] as const;
export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];

export interface PermissionDef { key: string; label: string; group: string; description?: string; }

export const PERMISSION_CATALOG: PermissionDef[] = [
  { key: 'employees.view', label: 'View employees', group: 'Employees' },
  { key: 'employees.create', label: 'Create employees', group: 'Employees' },
  { key: 'employees.edit', label: 'Edit employees', group: 'Employees' },
  { key: 'employees.deactivate', label: 'Suspend/deactivate employees', group: 'Employees' },
  { key: 'employees.delete', label: 'Archive/delete employees', group: 'Employees' },
  { key: 'permissions.manage', label: 'Manage roles & permissions', group: 'Employees' },
  { key: 'customers.read', label: 'View customers', group: 'Customers' },
  { key: 'customers.write', label: 'Create/edit customers', group: 'Customers' },
  { key: 'customers.assign', label: 'Assign customers', group: 'Customers' },
  { key: 'customers.followup', label: 'Manage follow-ups', group: 'Customers' },
  { key: 'leads.read', label: 'View leads', group: 'Leads' },
  { key: 'leads.write', label: 'Manage leads', group: 'Leads' },
  { key: 'whatsapp.read', label: 'View WhatsApp inbox', group: 'WhatsApp' },
  { key: 'whatsapp.write', label: 'Send/reply WhatsApp', group: 'WhatsApp' },
  { key: 'tasks.read', label: 'View tasks/follow-ups', group: 'Tasks' },
  { key: 'tasks.write', label: 'Create/update tasks', group: 'Tasks' },
  { key: 'cars.read', label: 'View vehicles/inventory', group: 'Vehicles' },
  { key: 'cars.write', label: 'Manage vehicles/inventory', group: 'Vehicles' },
  { key: 'crm.read', label: 'View CRM', group: 'CRM' },
  { key: 'crm.write', label: 'Manage CRM', group: 'CRM' },
  { key: 'finance.read', label: 'View finance', group: 'Finance' },
  { key: 'finance.write', label: 'Manage finance', group: 'Finance' },
  { key: 'loans.read', label: 'View loans', group: 'Finance' },
  { key: 'loans.write', label: 'Manage loans', group: 'Finance' },
  { key: 'contracts.read', label: 'View contracts', group: 'Finance' },
  { key: 'contracts.write', label: 'Manage contracts', group: 'Finance' },
  { key: 'reports.read', label: 'View reports', group: 'Reports' },
  { key: 'reports.write', label: 'Manage reports', group: 'Reports' },
  { key: 'vehicle-requests.read', label: 'View vehicle requests', group: 'Operations' },
  { key: 'vehicle-requests.write', label: 'Manage vehicle requests', group: 'Operations' },
  { key: 'charging.read', label: 'View charging', group: 'Operations' },
  { key: 'charging.write', label: 'Manage charging', group: 'Operations' },
  { key: 'discovery.read', label: 'View discovery', group: 'Operations' },
  { key: 'discovery.write', label: 'Manage discovery', group: 'Operations' },
  { key: 'showroom.read', label: 'View showroom partnerships', group: 'Operations' },
  { key: 'showroom.write', label: 'Manage showroom partnerships', group: 'Operations' },
  { key: 'notifications.read', label: 'View notifications', group: 'System' },
  { key: 'notifications.write', label: 'Manage notifications', group: 'System' },
];

export const PERMISSION_KEYS = PERMISSION_CATALOG.map((p) => p.key);

export const ROLE_PERMISSIONS: Record<EmployeeRole, string[]> = {
  sales: ['customers.read', 'customers.write', 'customers.followup', 'tasks.read', 'tasks.write', 'leads.read', 'leads.write', 'whatsapp.read', 'whatsapp.write', 'cars.read', 'vehicle-requests.read', 'vehicle-requests.write', 'notifications.read', 'notifications.write'],
  finance: ['customers.read', 'customers.followup', 'finance.read', 'finance.write', 'tasks.read', 'tasks.write', 'loans.read', 'loans.write', 'reports.read', 'contracts.read', 'contracts.write', 'cars.read', 'notifications.read', 'notifications.write'],
  operations: ['customers.read', 'customers.followup', 'crm.read', 'crm.write', 'tasks.read', 'tasks.write', 'whatsapp.read', 'whatsapp.write', 'charging.read', 'charging.write', 'discovery.read', 'discovery.write', 'showroom.read', 'showroom.write', 'cars.read', 'cars.write', 'vehicle-requests.read', 'vehicle-requests.write', 'notifications.read', 'notifications.write'],
  // Support can read the central WhatsApp inbox (server-side redaction and route scoping enforce no sales/private fields and no mutations).
  support: ['whatsapp.read', 'notifications.read', 'notifications.write'],
  viewer: ['reports.read', 'cars.read', 'notifications.read', 'notifications.write'],
  manager: ['employees.view', 'customers.read', 'customers.write', 'customers.assign', 'customers.followup', 'tasks.read', 'tasks.write', 'leads.read', 'whatsapp.read', 'whatsapp.write', 'cars.read', 'reports.read', 'vehicle-requests.read', 'notifications.read', 'notifications.write'],
  finance_operations: ['customers.read', 'customers.followup', 'finance.read', 'finance.write', 'loans.read', 'loans.write', 'contracts.read', 'contracts.write', 'tasks.read', 'tasks.write', 'crm.read', 'crm.write', 'whatsapp.read', 'whatsapp.write', 'charging.read', 'charging.write', 'discovery.read', 'discovery.write', 'showroom.read', 'showroom.write', 'cars.read', 'cars.write', 'vehicle-requests.read', 'vehicle-requests.write', 'reports.read', 'notifications.read', 'notifications.write'],
};

export const ROLE_META: Record<EmployeeRole, { label: string; department: EmployeeDepartment; defaultPosition: string; responsibilities: string[] }> = {
  sales: { label: 'Sales', department: 'Sales', defaultPosition: 'Sales Executive', responsibilities: ['Handle assigned customers and leads', 'Follow up prospects and bookings', 'Use WhatsApp for authorized customer communication', 'Request/view relevant vehicles and inventory'] },
  finance: { label: 'Finance', department: 'Finance', defaultPosition: 'Finance Officer', responsibilities: ['Manage authorized finance records', 'Track loans, contracts, and payments', 'Follow up finance-related customer tasks', 'View reports relevant to finance'] },
  operations: { label: 'Operations', department: 'Operations', defaultPosition: 'Operations Officer', responsibilities: ['Manage operational workflows', 'Handle CRM/charging/discovery/showroom operations', 'Coordinate follow-ups and customer support tasks', 'Maintain vehicle/inventory operational data'] },
  support: { label: 'Support', department: 'Support', defaultPosition: 'Support Officer', responsibilities: ['View authorized WhatsApp conversations', 'Assist customers through permitted channels', 'Track assigned follow-ups'] },
  viewer: { label: 'Viewer', department: 'Management', defaultPosition: 'Viewer', responsibilities: ['View permitted reports and records'] },
  manager: { label: 'Manager', department: 'Management', defaultPosition: 'Manager', responsibilities: ['Oversee assigned team workflows', 'Monitor customers and follow-ups', 'Coordinate sales/operations communication'] },
  finance_operations: { label: 'Finance & Operations', department: 'Finance & Operations', defaultPosition: 'Finance & Operations Officer', responsibilities: ['Handle authorized finance and operations workflows', 'Manage finance records and operational tasks', 'Coordinate customers, follow-ups, and vehicle operations'] },
};

export function isEmployeeRole(role: string): role is EmployeeRole {
  return EMPLOYEE_ROLES.includes(role as EmployeeRole);
}

export function normalizeRole(role: string): EmployeeRole | null {
  const r = String(role || '').trim().toLowerCase();
  return isEmployeeRole(r) ? r : null;
}

export function roleDefaultPermissions(role: string): string[] {
  const r = normalizeRole(role);
  return r ? [...ROLE_PERMISSIONS[r]] : [];
}

export function hasPermission(role: string, permission: string): boolean {
  const r = normalizeRole(role);
  return !!r && ROLE_PERMISSIONS[r].includes(permission);
}

export function roleLabel(role: string): string {
  const r = normalizeRole(role);
  return r ? ROLE_META[r].label : role;
}
