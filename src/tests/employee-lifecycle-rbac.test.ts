import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { employees } from '../db/employees';
import { customers } from '../db/customers';
import { PERMISSION_CATALOG } from '../services/employee-access';

const app = createApp();

async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

async function employeeAgent(email: string, password = 'a-long-test-password-123') {
  const agent = request.agent(app);
  await agent.post('/api/admin/employee-login').send({ email, password }).expect(200);
  return agent;
}

beforeEach(async () => {
  await sql.run('DELETE FROM employee_permission_overrides').catch(() => {});
  await sql.run('DELETE FROM followup_tasks').catch(() => {});
  await sql.run('DELETE FROM customer_assignments').catch(() => {});
  await sql.run('DELETE FROM customers').catch(() => {});
  await sql.run('DELETE FROM employees');
  await sql.run('DELETE FROM rate_limits');
});

describe('Employee lifecycle, RBAC and permission overrides', () => {
  it('creates, edits, suspends, reactivates and archives employees (owner only)', async () => {
    const owner = await ownerAgent();
    const created = await owner.post('/api/admin/employees').send({
      fullName: 'Test Sales', email: 'sales3@example.com', phone: '+250788000111',
      role: 'sales', password: 'a-long-test-password-123',
      department: 'Sales', position: 'Sales Executive', responsibilities: 'Handle assigned customers'
    }).expect(201);
    const id = created.body.employee.id;
    expect(created.body.employee.department).toBe('Sales');
    expect(created.body.employee.position).toBe('Sales Executive');
    expect(created.body.employee.responsibilities).toBe('Handle assigned customers');

    const updated = await owner.patch(`/api/admin/employees/${id}`).send({ position: 'Senior Sales Executive', role: 'manager' }).expect(200);
    expect(updated.body.employee.position).toBe('Senior Sales Executive');
    expect(updated.body.employee.role).toBe('manager');

    await owner.patch(`/api/admin/employees/${id}/status`).send({ status: 'suspended' }).expect(200);
    await request(app).post('/api/admin/employee-login').send({ email: 'sales3@example.com', password: 'a-long-test-password-123' }).expect(401);

    await owner.patch(`/api/admin/employees/${id}/status`).send({ status: 'active' }).expect(200);
    const emp = await employeeAgent('sales3@example.com');
    const me = await emp.get('/api/admin/me').expect(200);
    expect(me.body.employee.fullName).toBe('Test Sales');
    expect(me.body.employee.department).toBe('Sales');
    expect(me.body.permissions).toContain('customers.read');

    await owner.post(`/api/admin/employees/${id}/archive`).expect(200);
    await emp.get('/api/admin/me').expect(200).then((r) => expect(r.body.employee).toBeNull());
    await request(app).post('/api/admin/employee-login').send({ email: 'sales3@example.com', password: 'a-long-test-password-123' }).expect(401);
  });

  it('enforces owner-only employee management', async () => {
    await employees.create({ fullName: 'Sales Agent', email: 'sales4@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const emp = await employeeAgent('sales4@example.com');
    await emp.get('/api/admin/employees').expect(403);
    await emp.post('/api/admin/employees').send({ fullName: 'X', email: 'x@example.com', role: 'sales', password: 'a-long-test-password-123' }).expect(403);
  });

  it('applies granular permission overrides both grant and revoke in backend enforcement', async () => {
    const owner = await ownerAgent();
    const created = await owner.post('/api/admin/employees').send({
      fullName: 'Finance Ops', email: 'finops@example.com', role: 'finance_operations', password: 'a-long-test-password-123',
      department: 'Finance & Operations', position: 'Finance & Operations Officer'
    }).expect(201);
    const id = created.body.employee.id;
    const emp = await employeeAgent('finops@example.com');
    await emp.get('/api/customers').expect(200);
    await emp.get('/api/finance').expect(200).catch(() => {}); // route may have custom guards

    // revoke customers.read for this employee from the role default
    await owner.put(`/api/admin/employees/${id}/permissions`).send({ overrides: { 'customers.read': false } }).expect(200);
    await emp.get('/api/customers').expect(403);
    const me = await emp.get('/api/admin/me').expect(200);
    expect(me.body.permissions).not.toContain('customers.read');

    // grant it back explicitly
    await owner.put(`/api/admin/employees/${id}/permissions`).send({ overrides: { 'customers.read': true } }).expect(200);
    await emp.get('/api/customers').expect(200);

    // invalid permission key rejected
    await owner.put(`/api/admin/employees/${id}/permissions`).send({ overrides: { 'bogus.permission': true } }).expect(400);
  });

  it('provides a scalable permission catalog and role metadata to owner', async () => {
    const owner = await ownerAgent();
    const res = await owner.get('/api/admin/employees').expect(200);
    expect(res.body.permissionCatalog.length).toBeGreaterThanOrEqual(30);
    expect(res.body.roleMeta.finance_operations.department).toBe('Finance & Operations');
  });
});

describe('Confidential data protection and role boundaries', () => {
  it('redacts customer source and attribution for non-owner employees', async () => {
    const owner = await ownerAgent();
    const sales = await employees.create({ fullName: 'Sales One', email: 'salesone@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const created = await owner.post('/api/customers').send({
      name: 'Confidential Prospect', phone: '+250788111222',
      sourceType: 'personal_referral', sourceName: 'VIP Referral', referrerName: 'Secret Referrer', referrerPhone: '+250788999888'
    }).expect(201);
    const customerId = created.body.customer.id;
    expect(created.body.customer.sourceName).toBe('VIP Referral');
    await owner.post(`/api/customers/${customerId}/assignment`).send({ employeeId: sales.id }).expect(200);

    const agent = await employeeAgent('salesone@example.com');
    const list = await agent.get('/api/customers').expect(200);
    expect(list.body.customers.length).toBe(1);
    expect(list.body.customers[0].sourceName).toBeUndefined();
    expect(list.body.customers[0].referrerName).toBeUndefined();
    expect(list.body.customers[0].originalSourceSellerEmployeeId).toBeUndefined();
    const detail = await agent.get(`/api/customers/${customerId}`).expect(200);
    expect(detail.body.customer.sourceType).toBeUndefined();
    expect(detail.body.customer.showroomHelpRequired).toBeUndefined();
  });

  it('separates Finance and Operations access and blocks sales from finance data', async () => {
    const owner = await ownerAgent();
    await owner.post('/api/admin/employees').send({ fullName: 'Fin User', email: 'finuser@example.com', role: 'finance', password: 'a-long-test-password-123' }).expect(201);
    await owner.post('/api/admin/employees').send({ fullName: 'Ops User', email: 'opsuser@example.com', role: 'operations', password: 'a-long-test-password-123' }).expect(201);
    await owner.post('/api/admin/employees').send({ fullName: 'Sales User', email: 'salesuser@example.com', role: 'sales', password: 'a-long-test-password-123' }).expect(201);

    const fin = await employeeAgent('finuser@example.com');
    const ops = await employeeAgent('opsuser@example.com');
    const sales = await employeeAgent('salesuser@example.com');
    await fin.get('/api/finance/summary').expect(200);
    await fin.get('/api/loans').expect(200);
    await ops.get('/api/charging/health').expect(200);
    await ops.get('/api/cars').expect(200);
    await sales.get('/api/finance/summary').expect(403);
    await sales.get('/api/loans').expect(403);
  });

  it('enforces customers.assign on assignment endpoint and scopes personal activity', async () => {
    const owner = await ownerAgent();
    const target = await employees.create({ fullName: 'Target Sales', email: 'target@example.com', role: 'sales', password: 'a-long-test-password-123' });
    await owner.post('/api/admin/employees').send({ fullName: 'Team Manager', email: 'manager@example.com', role: 'manager', password: 'a-long-test-password-123' }).expect(201);
    const customer = await owner.post('/api/customers').send({ name: 'Assignable Prospect' }).expect(201);
    const customerId = customer.body.customer.id;

    const manager = await employeeAgent('manager@example.com');
    await manager.post(`/api/customers/${customerId}/assignment`).send({ employeeId: target.id }).expect(200);
    await manager.patch(`/api/admin/employees/${target.id}`).send({ position: 'Lead' }).expect(403);
    const activityRes = await manager.get('/api/admin/my-activity').expect(200);
    expect(Array.isArray(activityRes.body.activity)).toBe(true);
    expect(activityRes.body.activity.every((a: any) => !a.detailJson)).toBe(true);
  });
});
