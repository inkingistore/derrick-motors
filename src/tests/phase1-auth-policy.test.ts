import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { employees } from '../db/employees';
import { customers } from '../db/customers';
import { whatsappConversations } from '../db/whatsapp-conversations';
import { resolvePrincipal, principalActorLabel } from '../services/auth-principal';
import { canAccessCentralInbox, canViewCustomer, canViewConversation, canChangeOwnership, canViewCommission, canViewPayroll } from '../services/access-policy';
import { redactConversationForPrincipal, redactMessageForPrincipal } from '../services/redaction';

const app = createApp();

async function ownerAgent() {
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  return agent;
}

beforeEach(async () => {
  await sql.run('DELETE FROM whatsapp_conversations').catch(() => {});
  await sql.run('DELETE FROM customers').catch(() => {});
  await sql.run('DELETE FROM employees');
  await sql.run('DELETE FROM rate_limits');
});

describe('Phase 1 principal identity', () => {
  it('returns explicit owner principal on login and /me', async () => {
    const agent = request.agent(app);
    const login = await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
    expect(login.body.principal).toEqual({ type: 'owner', id: 'owner', role: 'owner' });

    const me = await agent.get('/api/admin/me').expect(200);
    expect(me.body.isAdmin).toBe(true);
    expect(me.body.principal).toEqual({ type: 'owner', id: 'owner', role: 'owner' });
  });

  it('returns explicit employee principal on login and /me', async () => {
    const employee = await employees.create({
      fullName: 'Sales Agent',
      email: 'sales@example.com',
      role: 'sales',
      password: 'a-long-test-password-123',
    });
    const agent = request.agent(app);
    const login = await agent.post('/api/admin/employee-login').send({ email: 'sales@example.com', password: 'a-long-test-password-123' }).expect(200);
    expect(login.body.principal).toEqual({ type: 'employee', id: String(employee.id), employeeId: employee.id, role: 'sales' });

    const me = await agent.get('/api/admin/me').expect(200);
    expect(me.body.isAdmin).toBe(false);
    expect(me.body.principal).toEqual({ type: 'employee', id: String(employee.id), employeeId: employee.id, role: 'sales' });
  });

  it('separates owner and employee identities and rejects disabled employee session', async () => {
    const employee = await employees.create({
      fullName: 'Support Agent',
      email: 'support@example.com',
      role: 'support',
      password: 'a-long-test-password-123',
    });
    const support = request.agent(app);
    await support.post('/api/admin/employee-login').send({ email: 'support@example.com', password: 'a-long-test-password-123' }).expect(200);

    const owner = await ownerAgent();
    const ownerMe = await owner.get('/api/admin/me').expect(200);
    const supportMe = await support.get('/api/admin/me').expect(200);
    expect(ownerMe.body.principal.type).toBe('owner');
    expect(supportMe.body.principal.type).toBe('employee');
    expect(supportMe.body.principal.employeeId).toBe(employee.id);

    await owner.patch(`/api/admin/employees/${employee.id}/status`).send({ status: 'disabled' }).expect(200);
    await support.get('/api/admin/me').expect(200).expect(({ body }) => {
      expect(body.isAdmin).toBe(false);
      expect(body.employee).toBeNull();
      expect(body.principal).toBeNull();
    });
    await support.get('/api/whatsapp/conversations').expect(401);
  });
});

describe('Phase 1 resource-level policy primitives', () => {
  it('resolves principals safely from sessions', () => {
    expect(resolvePrincipal(undefined)).toBeNull();
    expect(resolvePrincipal({ isAdmin: true, principalId: 'owner' })).toMatchObject({ type: 'owner', id: 'owner', isAdmin: true });
    expect(resolvePrincipal({ employeeId: 7, employeeRole: 'sales', authVersion: 2, principalId: '7' })).toMatchObject({ type: 'employee', id: '7', employeeId: 7, role: 'sales' });
    expect(resolvePrincipal({ employeeId: 7, employeeRole: 'sales' } as any)).toBeNull();
    expect(principalActorLabel({ type: 'owner', id: 'owner', isAdmin: true, role: 'owner' })).toBe('owner:owner');
  });

  it('enforces central inbox and ownership policies', () => {
    const owner = { type: 'owner', id: 'owner', isAdmin: true, role: 'owner' } as const;
    const salesA = { type: 'employee', id: '1', isAdmin: false, employeeId: 1, role: 'sales', authVersion: 1 } as const;
    const salesB = { type: 'employee', id: '2', isAdmin: false, employeeId: 2, role: 'sales', authVersion: 1 } as const;
    const support = { type: 'employee', id: '3', isAdmin: false, employeeId: 3, role: 'support', authVersion: 1 } as const;

    expect(canAccessCentralInbox(owner)).toBe(true);
    expect(canAccessCentralInbox(support)).toBe(true);
    expect(canAccessCentralInbox(salesA)).toBe(false);

    const ownCustomer = { originalSourceSellerEmployeeId: 1 };
    const otherCustomer = { originalSourceSellerEmployeeId: 2 };
    expect(canViewCustomer(owner, otherCustomer)).toEqual({ allowed: true });
    expect(canViewCustomer(salesA, ownCustomer)).toEqual({ allowed: true });
    expect(canViewCustomer(salesA, otherCustomer, { hideExistence: true })).toEqual({ allowed: false, reason: 'Not found', status: 404 });
    expect(canViewCustomer(support, ownCustomer, { hideExistence: true }).allowed).toBe(false);
    expect(canViewCustomer(salesB, ownCustomer).allowed).toBe(false);

    expect(canViewConversation(support, { originalSourceSellerEmployeeId: 1 }).allowed).toBe(true);
    const deniedConversation = canViewConversation(salesA, { originalSourceSellerEmployeeId: 2 }, { hideExistence: true });
    expect(deniedConversation.allowed).toBe(false);
    if (!deniedConversation.allowed) expect(deniedConversation.status).toBe(404);

    expect(canChangeOwnership(owner).allowed).toBe(true);
    expect(canChangeOwnership(salesA).allowed).toBe(false);
    expect(canChangeOwnership(support).allowed).toBe(false);
    expect(canViewCommission(support).allowed).toBe(false);
    expect(canViewPayroll(support).allowed).toBe(false);
  });

  it('enforces Phase 2 support boundaries: central inbox read (redacted) but no customer-route or mutation access', async () => {
    await employees.create({
      fullName: 'Support Agent',
      email: 'support@example.com',
      role: 'support',
      password: 'a-long-test-password-123',
    });
    const sales = await employees.create({
      fullName: 'Sales Agent',
      email: 'sales-phase2@example.com',
      role: 'sales',
      password: 'a-long-test-password-123',
    });
    const customer = await customers.create({ name: 'Sensitive', phone: '+250788000001', whatsapp: '+250788000001' });
    await customers.setOriginalSourceSeller(customer.id, sales.id, 'owner');
    const conversation = await whatsappConversations.create({
      customerPhone: '+250788000001',
      customerId: customer.id,
      employeeId: sales.id,
      phoneNumberId: 'support-test-number',
    });

    const agent = request.agent(app);
    await agent.post('/api/admin/employee-login').send({ email: 'support@example.com', password: 'a-long-test-password-123' }).expect(200);

    // Support is not a CRM customer manager.
    await agent.get('/api/customers').expect(403);

    // Support can view the central inbox, but sensitive routing/ownership fields are redacted.
    const list = await agent.get('/api/whatsapp/conversations').expect(200);
    const row = list.body.conversations.find((c: any) => c.id === conversation.id);
    expect(row).toBeTruthy();
    expect(row.customerPhone).toBe('+250788000001');
    expect(row.phoneNumberId).toBeUndefined();
    expect(row.employeeId).toBeUndefined();
    expect(row.originalSourceSellerEmployeeId).toBeUndefined();

    const detail = await agent.get(`/api/whatsapp/conversations/${conversation.id}`).expect(200);
    expect(detail.body.conversation.phoneNumberId).toBeUndefined();
    expect(detail.body.conversation.originalSourceSellerEmployeeId).toBeUndefined();

    // Support is read-only (no reply/note/handling mutation). Permission middleware blocks writes.
    await agent.post(`/api/whatsapp/conversations/${conversation.id}/notes`).send({ body: 'nope' }).expect(403);
    await agent.post(`/api/whatsapp/conversations/${conversation.id}/reply`).set('Idempotency-Key', 'support-reply-1').send({ body: 'nope' }).expect(403);
  });
});

describe('Phase 1 server-side redaction primitives', () => {
  it('redacts support-forbidden conversation/message fields', () => {
    const support = { type: 'employee', id: '3', isAdmin: false, employeeId: 3, role: 'support', authVersion: 1 } as const;
    const owner = { type: 'owner', id: 'owner', isAdmin: true, role: 'owner' } as const;

    const conversation = {
      id: 10,
      customerName: 'Jane',
      customerPhone: '+23270000000',
      phoneNumberId: 'meta-phone-1',
      employeeId: 1,
      assignedEmployeeName: 'Sales A',
      originalSourceSellerEmployeeId: 1,
      currentRelationshipOwnerEmployeeId: 2,
      lastMessagePreview: 'hello',
    };
    const redacted = redactConversationForPrincipal(conversation, support);
    expect(redacted.customerName).toBe('Jane');
    expect(redacted.customerPhone).toBe('+23270000000');
    expect(redacted.lastMessagePreview).toBe('hello');
    expect((redacted as any).phoneNumberId).toBeUndefined();
    expect((redacted as any).employeeId).toBeUndefined();
    expect((redacted as any).assignedEmployeeName).toBeUndefined();
    expect((redacted as any).originalSourceSellerEmployeeId).toBeUndefined();
    expect((redacted as any).currentRelationshipOwnerEmployeeId).toBeUndefined();

    const ownerView = redactConversationForPrincipal(conversation, owner);
    expect(ownerView.phoneNumberId).toBe('meta-phone-1');
    expect(ownerView.assignedEmployeeName).toBe('Sales A');

    const msg = { id: 1, body: 'hi', phoneNumberId: 'meta-phone-1', employeeId: 1, storagePath: 'secret/path' };
    const redactedMsg = redactMessageForPrincipal(msg, support);
    expect(redactedMsg.body).toBe('hi');
    expect((redactedMsg as any).phoneNumberId).toBeUndefined();
    expect((redactedMsg as any).employeeId).toBeUndefined();
    expect((redactedMsg as any).storagePath).toBeUndefined();
  });
});
