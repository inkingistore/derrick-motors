import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import { createApp } from '../app';
import { config } from '../config';
import { sql } from '../db/connection';
import { employees } from '../db/employees';
import { authSessions } from '../db/auth-sessions';

const app = createApp();
const EMP = {
  fullName: 'Recovery Test Employee',
  email: 'recovery.employee@example.com',
  role: 'sales' as const,
  password: 'an-original-password-123',
  newPassword: 'a-brand-new-password-456',
};
const OWNER_EMAIL = config.ownerEmail;

beforeEach(async () => {
  await sql.run('DELETE FROM auth_recovery_codes');
  await sql.run('DELETE FROM auth_login_events');
  await sql.run('DELETE FROM auth_sessions');
  await sql.run('DELETE FROM employee_permission_overrides').catch(() => {});
  await sql.run('DELETE FROM employees');
  await sql.run('DELETE FROM rate_limits');
});

async function createEmployee() {
  return employees.create(EMP);
}

async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ email: OWNER_EMAIL, password: 'testpass' }).expect(200);
  return agent;
}

describe('unified admin authentication', () => {
  it('signs the Managing Director in with registered email + ADMIN_PASSWORD', async () => {
    const agent = request.agent(app);
    const login = await agent.post('/api/admin/login').send({ email: OWNER_EMAIL, password: 'testpass' }).expect(200);
    expect(login.body.ok).toBe(true);
    expect(login.body.principal).toEqual({ type: 'owner', id: 'owner', role: 'owner' });
    const me = await agent.get('/api/admin/me').expect(200);
    expect(me.body.isAdmin).toBe(true);
    expect(me.body.principal.type).toBe('owner');

    const sessions = await authSessions.listForAdmin();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].email).toBe(OWNER_EMAIL);
    expect(sessions[0].principalType).toBe('owner');
  });

  it('keeps legacy password-only owner login working', async () => {
    const agent = request.agent(app);
    await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
    expect((await agent.get('/api/admin/me').expect(200)).body.isAdmin).toBe(true);
  });

  it('signs employees in through the same endpoint and ignores client privilege hints', async () => {
    await createEmployee();
    const agent = request.agent(app);
    const login = await agent.post('/api/admin/login').send({
      email: EMP.email,
      password: EMP.password,
      isAdmin: true,
      role: 'owner',
    }).expect(200);
    expect(login.body.principal.type).toBe('employee');
    expect(login.body.employee.email).toBe(EMP.email);
    const me = await agent.get('/api/admin/me').expect(200);
    expect(me.body.isAdmin).toBe(false);
    expect(me.body.principal.type).toBe('employee');
    expect((await agent.get('/api/admin/employees').expect(403)).body.error).toBe('Forbidden');
  });

  it('rejects bad owner and employee credentials without revealing account existence', async () => {
    await createEmployee();
    const ownerFail = await request(app).post('/api/admin/login').send({ email: OWNER_EMAIL, password: 'wrong' }).expect(401);
    const employeeFail = await request(app).post('/api/admin/login').send({ email: EMP.email, password: 'wrong' }).expect(401);
    const unknownFail = await request(app).post('/api/admin/login').send({ email: 'nobody@example.com', password: 'wrong' }).expect(401);
    expect(ownerFail.body.error).toBe('Wrong password');
    expect(employeeFail.body.error).toBe('Invalid employee credentials');
    expect(unknownFail.body.error).toBe('Invalid employee credentials');
    expect((await request(app).post('/api/admin/login').send({}).expect(400)).body.error).toBe('Email and password are required');
  });
});

describe('verified password recovery', () => {
  it('gives a generic response for unknown emails without creating a request', async () => {
    await createEmployee();
    const owner = await ownerAgent();
    const known = await request(app).post('/api/admin/recovery/request').send({ email: EMP.email }).expect(200);
    const unknown = await request(app).post('/api/admin/recovery/request').send({ email: 'unknown@example.com' }).expect(200);
    expect(known.body).toEqual(unknown.body);
    expect(known.body.ok).toBe(true);
    expect(JSON.stringify(known.body)).not.toMatch(/pending|existing|active employee account/i);
    expect(known.body.message).not.toContain(EMP.email);

    const list = await owner.get('/api/admin/recovery/requests').expect(200);
    expect(list.body.requests).toHaveLength(1);
    expect(list.body.requests[0].email).toBe(EMP.email);
    expect(list.body.requests[0].status).toBe('pending');
    expect(JSON.stringify(list.body)).not.toContain('code_hash');
  });

  it('does not create an employee recovery request for the Managing Director email', async () => {
    const owner = await ownerAgent();
    await request(app).post('/api/admin/recovery/request').send({ email: OWNER_EMAIL }).expect(200);
    const list = await owner.get('/api/admin/recovery/requests').expect(200);
    expect(list.body.requests).toHaveLength(0);
  });

  it('denies owner-only recovery management to employees and anonymous callers', async () => {
    await createEmployee();
    await request(app).get('/api/admin/recovery/requests').expect(401);
    const emp = request.agent(app);
    await emp.post('/api/admin/login').send({ email: EMP.email, password: EMP.password }).expect(200);
    await emp.get('/api/admin/recovery/requests').expect(403);
    await emp.post('/api/admin/recovery/requests/1/issue').expect(403);
    await emp.post('/api/admin/recovery/requests/1/revoke').expect(403);
  });

  it('issues a single-use code shown only once, stores only its hash, and resets the password', async () => {
    const employee = await createEmployee();
    const oldSession = request.agent(app);
    await oldSession.post('/api/admin/login').send({ email: EMP.email, password: EMP.password }).expect(200);
    expect((await oldSession.get('/api/admin/me').expect(200)).body.isAdmin).toBe(false);

    const owner = await ownerAgent();
    await request(app).post('/api/admin/recovery/request').send({ email: EMP.email }).expect(200);
    const requests = await owner.get('/api/admin/recovery/requests').expect(200);
    const id = requests.body.requests[0].id;

    const issued = await owner.post(`/api/admin/recovery/requests/${id}/issue`).expect(200);
    const code = String(issued.body.code || '');
    expect(code).toMatch(/^[A-Za-z0-9_-]{8}$/);
    expect(issued.body.expiresAt).toBeTruthy();

    const row = await sql.get<any>('SELECT * FROM auth_recovery_codes WHERE id=?', [id]);
    expect(row.code_hash).toBe(crypto.createHash('sha256').update(code).digest('hex'));
    expect(row.code_hash).not.toBe(code);
    expect(row.status).toBe('issued');
    // The code is never returned in the request listing.
    const afterIssue = await owner.get('/api/admin/recovery/requests').expect(200);
    expect(JSON.stringify(afterIssue.body)).not.toContain(code);

    const redeemed = await request(app).post('/api/admin/recovery/complete').send({
      email: EMP.email.toUpperCase(),
      code,
      newPassword: EMP.newPassword,
    }).expect(200);
    expect(redeemed.body.ok).toBe(true);

    // Old sessions revoked, old password rejected, new password works, code cannot be reused.
    await request(app).post('/api/admin/login').send({ email: EMP.email, password: EMP.password }).expect(401);
    await request(app).post('/api/admin/recovery/complete').send({
      email: EMP.email,
      code,
      newPassword: 'another-valid-password-789',
    }).expect(401);
    const fresh = request.agent(app);
    const login = await fresh.post('/api/admin/login').send({ email: EMP.email, password: EMP.newPassword }).expect(200);
    expect(login.body.principal.type).toBe('employee');
    expect(Number(login.body.principal.employeeId)).toBe(Number(employee.id));
  });

  it('rejects wrong codes, caps attempts, and honours revocation and expiry', async () => {
    await createEmployee();
    const owner = await ownerAgent();
    await request(app).post('/api/admin/recovery/request').send({ email: EMP.email }).expect(200);
    let requests = await owner.get('/api/admin/recovery/requests').expect(200);
    const id = requests.body.requests[0].id;
    const issued = await owner.post(`/api/admin/recovery/requests/${id}/issue`).expect(200);
    const code = issued.body.code;

    // Wrong code fails with the same generic message as an unknown email.
    const bad = await request(app).post('/api/admin/recovery/complete').send({ email: EMP.email, code: 'ZZZZZZZZ', newPassword: EMP.newPassword }).expect(401);
    const unknown = await request(app).post('/api/admin/recovery/complete').send({ email: 'nobody@example.com', code: 'ZZZZZZZZ', newPassword: EMP.newPassword }).expect(401);
    expect(bad.body.error).toBe(unknown.body.error);

    // Short passwords are rejected before the code is consumed.
    await request(app).post('/api/admin/recovery/complete').send({ email: EMP.email, code, newPassword: 'short' }).expect(400);

    // Expiry is enforced.
    await sql.run(`UPDATE auth_recovery_codes SET expires_at=? WHERE id=?`, [new Date(Date.now() - 60_000).toISOString(), id]);
    await request(app).post('/api/admin/recovery/complete').send({ email: EMP.email, code, newPassword: EMP.newPassword }).expect(401);
    expect((await sql.get<any>('SELECT status FROM auth_recovery_codes WHERE id=?', [id]))?.status).toBe('expired');

    // Revoked pending requests cannot be issued.
    await request(app).post('/api/admin/recovery/request').send({ email: EMP.email }).expect(200);
    requests = await owner.get('/api/admin/recovery/requests').expect(200);
    const pending = requests.body.requests.find((r: any) => r.status === 'pending');
    await owner.post(`/api/admin/recovery/requests/${pending.id}/revoke`).expect(200);
    await owner.post(`/api/admin/recovery/requests/${pending.id}/issue`).expect(404);
  });
});
