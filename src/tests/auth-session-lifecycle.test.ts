import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { employees } from '../db/employees';
import { authSessions } from '../db/auth-sessions';

const app = createApp();
const PASSWORD = 'a-long-test-password-123';

beforeEach(async () => {
  await sql.run('DELETE FROM auth_login_events').catch(() => {});
  await sql.run('DELETE FROM auth_sessions').catch(() => {});
  await sql.run('DELETE FROM employee_permission_overrides').catch(() => {});
  await sql.run('DELETE FROM followup_tasks').catch(() => {});
  await sql.run('DELETE FROM customer_assignments').catch(() => {});
  await sql.run('DELETE FROM customers').catch(() => {});
  await sql.run('DELETE FROM employees');
  await sql.run('DELETE FROM rate_limits');
});

async function ownerLogin(ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0') {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass', remember: true }).set('User-Agent', ua).expect(200);
  return agent;
}

async function createEmployee(role: string, email: string, owner: request.Agent) {
  const res = await owner.post('/api/admin/employees').send({
    fullName: `Test ${role}`, email, role, password: PASSWORD,
    department: 'Sales', position: 'Staff',
  }).expect(201);
  return res.body.employee;
}

async function empLogin(email: string, ua: string, password = PASSWORD) {
  const agent = request.agent(app);
  await agent.post('/api/admin/employee-login').send({ email, password }).set('User-Agent', ua).expect(200);
  return agent;
}

describe('Authentication, device recognition and session lifecycle', () => {
  it('supports owner, finance, operations and finance_operations individual logins with role-based access', async () => {
    const owner = await ownerLogin();
    const finance = await createEmployee('finance', 'fin-auth@example.com', owner);
    const operations = await createEmployee('operations', 'ops-auth@example.com', owner);
    const combined = await createEmployee('finance_operations', 'fo-auth@example.com', owner);

    expect((await owner.get('/api/admin/me').expect(200)).body.isAdmin).toBe(true);

    const finAgent = await empLogin(finance.email, 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Firefox/120.0');
    const finMe = await finAgent.get('/api/admin/me').expect(200);
    expect(finMe.body.employee.email).toBe(finance.email);
    expect(finMe.body.permissions).toContain('finance.read');
    expect(finMe.body.permissions).not.toContain('crm.write');
    await finAgent.get('/api/finance/summary').expect(200);
    await finAgent.get('/api/crm/summary').expect(403);

    const opsAgent = await empLogin(operations.email, 'Mozilla/5.0 (Linux; Android 13) Chrome/120.0 Mobile');
    const opsMe = await opsAgent.get('/api/admin/me').expect(200);
    expect(opsMe.body.permissions).toContain('tasks.read');
    expect(opsMe.body.permissions).not.toContain('finance.read');

    const comboAgent = await empLogin(combined.email, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/605.1');
    const comboMe = await comboAgent.get('/api/admin/me').expect(200);
    expect(comboMe.body.employee.role).toBe('finance_operations');
    expect(comboMe.body.permissions).toContain('finance.read');
    expect(comboMe.body.permissions).toContain('tasks.read');
    await comboAgent.get('/api/finance/summary').expect(200);
    await comboAgent.get('/api/tasks').expect(200);
  });

  it('handles wrong password, unknown email and logs failed attempts', async () => {
    const owner = await ownerLogin();
    await createEmployee('sales', 'wrongpass@example.com', owner);
    await request(app).post('/api/admin/employee-login').send({ email: 'wrongpass@example.com', password: 'not-the-password' }).expect(401);
    await request(app).post('/api/admin/employee-login').send({ email: 'nobody@example.com', password: PASSWORD }).expect(401);
    const events = await owner.get('/api/admin/login-events').expect(200);
    expect(events.body.events.filter((e: any) => !e.success).length).toBeGreaterThanOrEqual(2);
  });

  it('records device info, supports multiple devices and revokes only the chosen device', async () => {
    const owner = await ownerLogin();
    const emp = await createEmployee('sales', 'multi@example.com', owner);
    const desktop = await empLogin(emp.email, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0');
    await empLogin(emp.email, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/605.1');

    const sessions = await owner.get('/api/admin/sessions').expect(200);
    const empSessions = sessions.body.sessions.filter((s: any) => s.employeeId === emp.id && s.status === 'active');
    expect(empSessions.length).toBe(2);
    const desktopSession = empSessions.find((s: any) => s.browser === 'Chrome');
    const phoneSession = empSessions.find((s: any) => s.deviceType === 'Mobile');
    expect(desktopSession.os).toBe('Windows');
    expect(phoneSession.os).toBe('iOS');

    await owner.post(`/api/admin/sessions/${desktopSession.id}/revoke`).expect(200);
    await desktop.get('/api/admin/me').expect(200).then((r) => expect(r.body.employee).toBeNull());
    await desktop.get('/api/tasks').expect(401);

    // Phone session is still active
    const stillActive = await owner.get('/api/admin/sessions').expect(200);
    expect(stillActive.body.sessions.find((s: any) => s.id === phoneSession.id).status).toBe('active');
  });

  it('genuinely terminates the session on manual logout (cookie reuse fails)', async () => {
    const owner = await ownerLogin();
    const emp = await createEmployee('sales', 'logout@example.com', owner);
    const agent = await empLogin(emp.email, 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0');
    const cookie = agent.jar.getCookie('admin_session', { domain: '127.0.0.1', path: '/', secure: false, script: false });
    expect(cookie).toBeTruthy();

    await agent.post('/api/admin/logout').expect(200);
    await agent.get('/api/admin/me').expect(200).then((r) => expect(r.body.employee).toBeNull());
    // Replaying the previously valid signed cookie must not restore the session.
    const replay = await request(app).get('/api/tasks').set('Cookie', `${cookie!.name}=${cookie!.value}`).expect(401);
    expect(replay.body.error).toMatch(/revoked|Session expired/i);
  });

  it('revokes all sessions for an employee and blocks employee self-revocation of others', async () => {
    const owner = await ownerLogin();
    const emp = await createEmployee('sales', 'allrev@example.com', owner);
    const a = await empLogin(emp.email, 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0');
    const b = await empLogin(emp.email, 'Mozilla/5.0 (iPhone) Safari/605.1');
    const other = await createEmployee('sales', 'otherrev@example.com', owner);
    const otherAgent = await empLogin(other.email, 'Mozilla/5.0 (Linux) Chrome/120.0');

    await otherAgent.post(`/api/admin/employees/${emp.id}/revoke-sessions`).expect(403);
    const res = await owner.post(`/api/admin/employees/${emp.id}/revoke-sessions`).expect(200);
    expect(res.body.revoked).toBe(2);
    await a.get('/api/admin/me').expect(200).then((r) => expect(r.body.employee).toBeNull());
    await b.get('/api/admin/me').expect(200).then((r) => expect(r.body.employee).toBeNull());
    await otherAgent.get('/api/admin/me').expect(200).then((r) => expect(r.body.employee?.email).toBe(other.email));
  });

  it('revokes active sessions on deactivation, archive and password reset, and enforces role/permission changes', async () => {
    const owner = await ownerLogin();
    const emp = await createEmployee('finance_operations', 'lifecycle@example.com', owner);
    const agent = await empLogin(emp.email, 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0');
    await agent.get('/api/finance/summary').expect(200);
    await agent.get('/api/tasks').expect(200);

    // Permission override removes finance.read without creating a new account
    const perms = await owner.get(`/api/admin/employees/${emp.id}/permissions`).expect(200);
    const overrides: Record<string, boolean | null> = {};
    for (const p of perms.body.catalog) overrides[p.key] = null;
    overrides['finance.read'] = false;
    await owner.put(`/api/admin/employees/${emp.id}/permissions`).send({ overrides }).expect(200);
    await agent.get('/api/finance/summary').expect(403);
    await agent.get('/api/tasks').expect(200);

    // Deactivation immediately revokes the session and prevents login
    await owner.patch(`/api/admin/employees/${emp.id}/status`).send({ status: 'suspended' }).expect(200);
    await agent.get('/api/admin/me').expect(200).then((r) => expect(r.body.employee).toBeNull());
    await agent.get('/api/tasks').expect(401);
    await request(app).post('/api/admin/employee-login').send({ email: emp.email, password: PASSWORD }).expect(401);

    // Reactivation + password reset revokes old sessions, new password works
    await owner.patch(`/api/admin/employees/${emp.id}/status`).send({ status: 'active' }).expect(200);
    const newAgent = await empLogin(emp.email, 'Mozilla/5.0 (Macintosh) Chrome/120.0');
    await owner.post(`/api/admin/employees/${emp.id}/reset-password`).send({ password: 'another-long-password-456' }).expect(200);
    await newAgent.get('/api/admin/me').expect(200).then((r) => expect(r.body.employee).toBeNull());
    await request(app).post('/api/admin/employee-login').send({ email: emp.email, password: PASSWORD }).expect(401);
    await request(app).post('/api/admin/employee-login').send({ email: emp.email, password: 'another-long-password-456' }).expect(200);

    // Archived employee cannot use an existing cookie
    const finalAgent = await empLogin(emp.email, 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0', 'another-long-password-456');
    await owner.post(`/api/admin/employees/${emp.id}/archive`).expect(200);
    await finalAgent.get('/api/admin/me').expect(200).then((r) => expect(r.body.employee).toBeNull());
  });

  it('all sessions are persisted with status transitions and never expose hashes or tokens', async () => {
    const owner = await ownerLogin();
    const emp = await createEmployee('sales', 'audit@example.com', owner);
    const agent = await empLogin(emp.email, 'Mozilla/5.0 (iPad; CPU OS 17_0) Safari/605.1');
    const sessions = await owner.get('/api/admin/sessions').expect(200);
    expect(sessions.body.sessions.length).toBeGreaterThanOrEqual(2);
    for (const s of sessions.body.sessions) {
      expect(s).not.toHaveProperty('sidHash');
      expect(s).not.toHaveProperty('userAgent');
    }
    const events = await authSessions.listLoginEvents(10);
    expect(events.length).toBeGreaterThanOrEqual(2);
    await agent.post('/api/admin/logout').expect(200);
    const after = await owner.get('/api/admin/sessions').expect(200);
    expect(after.body.sessions.some((s: any) => s.status === 'logged_out')).toBe(true);
  });
});
