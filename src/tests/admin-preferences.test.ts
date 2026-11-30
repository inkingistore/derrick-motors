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
  await sql.run("DELETE FROM settings WHERE k LIKE 'admin.theme.%'");
});

describe('admin appearance preferences', () => {
  it('defaults to system and persists a valid theme for the owner', async () => {
    const owner = await ownerAgent();
    const initial = await owner.get('/api/admin/preferences').expect(200);
    expect(initial.body.theme).toBe('system');

    await owner.put('/api/admin/preferences').send({ theme: 'dark' }).expect(200);
    const saved = await owner.get('/api/admin/preferences').expect(200);
    expect(saved.body.theme).toBe('dark');

    const me = await owner.get('/api/admin/me').expect(200);
    expect(me.body.theme).toBe('dark');

    await owner.put('/api/admin/preferences').send({ theme: 'neon' }).expect(400);
  });

  it('keeps each employee preference independent from the owner and other employees', async () => {
    const owner = await ownerAgent();
    await owner.put('/api/admin/preferences').send({ theme: 'dark' }).expect(200);

    await employees.create({ fullName: 'Sales Agent', email: 'sales@example.com', role: 'sales', password: 'a-long-test-password-123' });
    const sales = request.agent(app);
    const salesLogin = await sales.post('/api/admin/employee-login')
      .send({ email: 'sales@example.com', password: 'a-long-test-password-123' })
      .expect(200);
    expect(salesLogin.body.theme).toBe('system');

    await sales.put('/api/admin/preferences').send({ theme: 'light' }).expect(200);
    expect((await sales.get('/api/admin/preferences').expect(200)).body.theme).toBe('light');
    expect((await sales.get('/api/admin/me').expect(200)).body.theme).toBe('light');

    await employees.create({ fullName: 'Ops Agent', email: 'ops@example.com', role: 'operations', password: 'another-long-test-password' });
    const ops = request.agent(app);
    await ops.post('/api/admin/employee-login')
      .send({ email: 'ops@example.com', password: 'another-long-test-password' })
      .expect(200);
    expect((await ops.get('/api/admin/preferences').expect(200)).body.theme).toBe('system');

    expect((await owner.get('/api/admin/preferences').expect(200)).body.theme).toBe('dark');
    expect((await sales.get('/api/admin/preferences').expect(200)).body.theme).toBe('light');
  });

  it('requires an authenticated session', async () => {
    await request(app).get('/api/admin/preferences').expect(401);
    await request(app).put('/api/admin/preferences').send({ theme: 'dark' }).expect(401);
  });
});
