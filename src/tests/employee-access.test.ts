import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { employees } from '../db/employees';

const app = createApp();
async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

beforeEach(async () => {
  await sql.run('DELETE FROM employees');
  await sql.run('DELETE FROM rate_limits');
});

describe('employee accounts and role access', () => {
  it('allows the owner to create and list employees without exposing password hashes', async () => {
    const owner = await ownerAgent();
    const created = await owner.post('/api/admin/employees').send({
      fullName: 'Sales Agent', email: 'sales@example.com', role: 'sales', password: 'a-long-test-password-123',
    }).expect(201);
    expect(created.body.employee.email).toBe('sales@example.com');
    expect(created.body.employee.password_hash).toBeUndefined();
    const list = await owner.get('/api/admin/employees').expect(200);
    expect(list.body.employees).toHaveLength(1);
  });

  it('allows a sales employee to access customer records but not CRM administration', async () => {
    await employees.create({ fullName: 'Sales Agent', email: 'sales@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const agent = request.agent(app);
    await agent.post('/api/admin/employee-login').send({ email: 'sales@example.com', password: 'a-long-test-password-123' }).expect(200);
    await agent.get('/api/customers').expect(200);
    await agent.get('/api/crm/dealers').expect(403);
    await agent.get('/api/admin/employees').expect(403);
  });

  it('revokes an employee session immediately when the owner disables the account', async () => {
    const employee = await employees.create({ fullName: 'Sales Agent', email: 'sales@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const agent = request.agent(app);
    await agent.post('/api/admin/employee-login').send({ email: 'sales@example.com', password: 'a-long-test-password-123' }).expect(200);
    const owner = await ownerAgent();
    await owner.patch(`/api/admin/employees/${employee.id}/status`).send({ status: 'disabled' }).expect(200);
    await agent.get('/api/customers').expect(401);
  });

  it('rejects weak passwords and unknown roles', async () => {
    const owner = await ownerAgent();
    await owner.post('/api/admin/employees').send({ fullName: 'Agent', email: 'a@example.com', role: 'owner', password: 'short' }).expect(400);
  });
});
