import { notifications } from '../db/notifications';
import { employees } from '../db/employees';
import { EMPLOYEE_ROLES, hasPermission } from './employee-access';
import { enqueueEmployeeWhatsAppNotification, dispatchEmployeeWhatsAppNotification } from './whatsapp-notification-delivery';

export interface NotificationEventInput {
  eventKey: string;
  eventType: string;
  title: string;
  message: string;
  requiredPermission: string;
  assignedEmployeeId?: number | null;
  recipientEmployeeIds?: number[];
  resourceType?: string | null;
  resourceId?: string | number | null;
  ownerMessage?: string;
  employeeMessage?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Creates durable notifications for the owner and only employees whose current
 * role grants the event permission. A specifically assigned employee is also
 * included only if their role grants that permission. Owner receives all events.
 */
export async function publishNotification(input: NotificationEventInput): Promise<{ ownerCreated:boolean; employeeCount:number }> {
  const key = String(input.eventKey||'').trim();
  if (!key || key.length > 180) throw new Error('NOTIFICATION_EVENT_KEY_INVALID');
  if (!input.requiredPermission || !input.title.trim() || !input.message.trim()) throw new Error('NOTIFICATION_EVENT_INVALID');
  await notifications.create({
    recipientType:'owner', recipientId:'owner', eventKey:key, eventType:input.eventType,
    title:input.title.trim().slice(0,160), message:(input.ownerMessage||input.message).trim().slice(0,500),
    resourceType:input.resourceType??null, resourceId:input.resourceId==null?null:String(input.resourceId),
    requiredPermission:input.requiredPermission, metadata:input.metadata??{},
  });
  const activeEmployees = await employees.list();
  let employeeCount = 0;
  for (const employee of activeEmployees) {
    if (employee.status !== 'active') continue;
    if (!EMPLOYEE_ROLES.includes(employee.role as any) || !hasPermission(employee.role,input.requiredPermission)) continue;
    if (input.assignedEmployeeId && employee.id !== input.assignedEmployeeId) continue;
    if (input.recipientEmployeeIds && !input.recipientEmployeeIds.includes(employee.id)) continue;
    const employeeNotification = await notifications.create({
      recipientType:'employee', recipientId:String(employee.id), eventKey:key, eventType:input.eventType,
      title:input.title.trim().slice(0,160), message:(input.employeeMessage||input.message).trim().slice(0,500),
      resourceType:input.resourceType??null, resourceId:input.resourceId==null?null:String(input.resourceId),
      requiredPermission:input.requiredPermission, metadata:input.metadata??{},
    });
    employeeCount++;
    try {
      const deliveryId = await enqueueEmployeeWhatsAppNotification(employeeNotification.id, employee.id);
      if (deliveryId !== null) await dispatchEmployeeWhatsAppNotification(deliveryId);
    } catch (error) {
      console.error('[notifications] WhatsApp delivery enqueue/dispatch failed:', input.eventType, (error as Error)?.message || error);
    }
  }
  return { ownerCreated:true, employeeCount };
}

/** Best-effort event hook: business writes must not fail because the inbox is temporarily unavailable. */
export async function publishNotificationSafely(input: NotificationEventInput): Promise<void> {
  try { await publishNotification(input); }
  catch (error) { console.error('[notifications] event publish failed:', input.eventType, (error as Error)?.message || error); }
}
