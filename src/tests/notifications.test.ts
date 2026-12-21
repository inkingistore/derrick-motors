import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';
import { employees } from '../db/employees';
import { publishNotification } from '../services/notifications';
import { notificationWhatsAppDeliveries } from '../db/notification-whatsapp-deliveries';
import { notifications } from '../db/notifications';
import { buildSafeEmployeeWhatsAppTemplateParameters } from '../services/whatsapp-notification-delivery';

const app=createApp();
async function owner(){const agent=request.agent(app);await agent.post('/api/admin/login').send({password:'testpass'}).expect(200);return agent;}
async function employee(email:string,role:'sales'|'finance'|'operations'|'support'|'viewer'){
 const created=await employees.create({fullName:email,email,role,password:'a-long-test-password-123'});
 const agent=request.agent(app);await agent.post('/api/admin/employee-login').send({email,password:'a-long-test-password-123'}).expect(200);return {agent,created};
}
beforeEach(async()=>{await sql.run('DELETE FROM employee_notification_whatsapp_deliveries');await sql.run('DELETE FROM admin_notifications');await sql.run('DELETE FROM employee_notification_preferences');await sql.run('DELETE FROM employees');await sql.run('DELETE FROM rate_limits');});

describe('role-scoped notifications',()=>{
 it('uses generic lock-screen-safe copy and never forwards stored notification details to WhatsApp',()=>{
  const safe=buildSafeEmployeeWhatsAppTemplateParameters('loan.created');
  expect(safe.title).toBe('New loan application');
  expect(safe.message).not.toContain('customer');
  expect(safe.message).not.toContain('RWF');
  expect(buildSafeEmployeeWhatsAppTemplateParameters('unknown.sensitive_event').message).toBe('There is a new update for you. Open Derrick Motors CRM to review it.');
  expect(buildSafeEmployeeWhatsAppTemplateParameters('task.assigned').title).toBe('New task assigned');
  expect(buildSafeEmployeeWhatsAppTemplateParameters('task.status_changed').message).toContain('task status was updated');
 });

 it('stores notifications for owner and only employees with the required permission',async()=>{
  const sales=await employee('sales@example.com','sales');
  const finance=await employee('finance@example.com','finance');
  await publishNotification({eventKey:'loan:44:created',eventType:'loan.created',title:'New loan application',message:'A loan application was received.',requiredPermission:'loans.read',resourceType:'loan',resourceId:44});
  expect((await (await owner()).get('/api/notifications').expect(200)).body.notifications).toHaveLength(1);
  expect((await sales.agent.get('/api/notifications').expect(200)).body.notifications).toHaveLength(0);
  expect((await finance.agent.get('/api/notifications').expect(200)).body.notifications).toHaveLength(1);
 });
 it('can restrict an event to assigned and source employees while owner still receives it',async()=>{
  const assigned=await employee('assigned@example.com','sales');
  const source=await employee('source@example.com','sales');
  const other=await employee('other@example.com','sales');
  await publishNotification({eventKey:'whatsapp-inbound:wamid-1',eventType:'whatsapp.message_received',title:'New WhatsApp message',message:'A new WhatsApp message arrived in a conversation you can access.',requiredPermission:'whatsapp.read',recipientEmployeeIds:[assigned.created.id,source.created.id],resourceType:'whatsapp_conversation',resourceId:88});
  expect((await assigned.agent.get('/api/notifications').expect(200)).body.notifications).toHaveLength(1);
  expect((await source.agent.get('/api/notifications').expect(200)).body.notifications).toHaveLength(1);
  expect((await other.agent.get('/api/notifications').expect(200)).body.notifications).toHaveLength(0);
  expect((await (await owner()).get('/api/notifications').expect(200)).body.notifications).toHaveLength(1);
 });
 it('routes task assignment notifications only to the assigned employee while owner receives all',async()=>{
  const assigned=await employee('task-assigned@example.com','sales');
  const other=await employee('task-other@example.com','operations');
  await publishNotification({eventKey:'task:55:created',eventType:'task.assigned',title:'New task assigned',message:'A task has been assigned to you.',requiredPermission:'tasks.read',recipientEmployeeIds:[assigned.created.id],resourceType:'task',resourceId:55});
  expect((await assigned.agent.get('/api/notifications').expect(200)).body.notifications).toHaveLength(1);
  expect((await other.agent.get('/api/notifications').expect(200)).body.notifications).toHaveLength(0);
  expect((await (await owner()).get('/api/notifications').expect(200)).body.notifications).toHaveLength(1);
 });

 it('prevents one employee from reading or marking another employee notification',async()=>{
  const a=await employee('a@example.com','sales');
  const b=await employee('b@example.com','sales');
  await publishNotification({eventKey:'lead:7:new',eventType:'lead.created',title:'New lead',message:'New lead received.',requiredPermission:'leads.read'});
  const list=(await a.agent.get('/api/notifications').expect(200)).body.notifications;
  expect(list).toHaveLength(1);
  await b.agent.patch(`/api/notifications/${list[0].id}/read`).expect(200).expect(r=>expect(r.body.changed).toBe(false));
  expect((await a.agent.get('/api/notifications').expect(200)).body.unreadCount).toBe(1);
 });
 it('stores WhatsApp preference only after explicit employee opt-in',async()=>{
  const user=await employee('optin@example.com','sales');
  // Enabling WhatsApp notifications requires a valid employee phone number.
  await sql.run("UPDATE employees SET phone=? WHERE id=?", ['+250788000111', user.created.id]);
  expect((await user.agent.get('/api/notifications/preferences').expect(200)).body.whatsappEnabled).toBe(false);
  await user.agent.put('/api/notifications/preferences').send({whatsappEnabled:true}).expect(200).expect(r=>expect(r.body.whatsappEnabled).toBe(true));
  await user.agent.put('/api/notifications/preferences').send({whatsappEnabled:false}).expect(200).expect(r=>expect(r.body.whatsappEnabled).toBe(false));
 });

 it('keeps WhatsApp notification delivery idempotent and reconciles Meta delivery statuses',async()=>{
  const user=await employee('wa-delivery@example.com','sales');
  const notification=await notifications.create({recipientType:'employee',recipientId:String(user.created.id),eventKey:'wa-delivery:1',eventType:'lead.created',title:'New lead',message:'A new lead arrived.'});
  const first=await notificationWhatsAppDeliveries.enqueue({notificationId:notification.id,employeeId:user.created.id,recipientPhone:'250788000001'});
  const duplicate=await notificationWhatsAppDeliveries.enqueue({notificationId:notification.id,employeeId:user.created.id,recipientPhone:'250788000001'});
  expect(duplicate.id).toBe(first.id);
  const claimed=await notificationWhatsAppDeliveries.claim(first.id);
  expect(claimed?.status).toBe('PROCESSING');
  await notificationWhatsAppDeliveries.sent(first.id,'shared-phone-id','employee_alert','en','wamid.employee-alert-1');
  await notificationWhatsAppDeliveries.reconcileByWamid('wamid.employee-alert-1','delivered');
  await notificationWhatsAppDeliveries.reconcileByWamid('wamid.employee-alert-1','read');
  const row=await sql.get<{status:string;provider_message_id:string}>('SELECT status,provider_message_id FROM employee_notification_whatsapp_deliveries WHERE id=?',[first.id]);
  expect(row?.status).toBe('READ');
  expect(row?.provider_message_id).toBe('wamid.employee-alert-1');
 });
 it('exposes WhatsApp readiness only to the owner without returning secrets or recipient numbers',async()=>{
  const sales=await employee('readiness@example.com','sales');
  await sales.agent.get('/api/notifications/whatsapp-readiness').expect(403);
  const response=await (await owner()).get('/api/notifications/whatsapp-readiness').expect(200);
  expect(response.body).toHaveProperty('checks.templateConfigured');
  expect(response.body).toHaveProperty('checks.webhookSignatureConfigured');
  expect(response.body).toHaveProperty('checks.cronSecretConfigured');
  expect(response.body).toHaveProperty('webhook.subscriptionStatus', 'NOT_VERIFIED_BY_LOCAL_PREFLIGHT');
  expect(response.body).toHaveProperty('recovery.endpoint', '/api/cron/employee-notifications');
  expect(response.body).toHaveProperty('deliveries.PENDING');
  expect(response.body.sharedSender).not.toHaveProperty('phoneNumber');
  expect(response.body.sharedSender).not.toHaveProperty('accessToken');
  expect(response.body.ownerWhatsApp.configured).toBe(false);
 });
 it('requires authentication',async()=>{await request(app).get('/api/notifications').expect(401);});
});
