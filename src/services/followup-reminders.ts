import { work } from '../db/work';
import { publishNotificationSafely } from './notifications';

function dueKey(taskId: number, kind: 'due' | 'overdue', bucket: string) {
  return `followup:${taskId}:${kind}:${bucket}`;
}

export async function runFollowUpReminders(): Promise<{ dueSent: number; overdueSent: number; skipped: number }> {
  const result = { dueSent: 0, overdueSent: 0, skipped: 0 };
  let dueTasks: Awaited<ReturnType<typeof work.dueForReminder>> = [];
  let overdueTasks: Awaited<ReturnType<typeof work.overdueForReminder>> = [];
  try { dueTasks = await work.dueForReminder(15); } catch { dueTasks = []; }
  try { overdueTasks = await work.overdueForReminder(); } catch { overdueTasks = []; }

  for (const task of dueTasks) {
    const bucket = new Date(task.dueAt).toISOString().slice(0, 16); // minute bucket
    await publishNotificationSafely({
      eventKey: dueKey(task.id, 'due', bucket),
      eventType: 'task.due',
      title: 'Follow-up due soon',
      message: `Follow-up "${task.title}" for ${task.customerName || 'a customer'} is due soon.`,
      requiredPermission: 'tasks.read',
      recipientEmployeeIds: [task.assignedEmployeeId],
      resourceType: 'followup_task',
      resourceId: task.id,
      employeeMessage: `Follow-up due soon: "${task.title}" (${task.customerName || 'customer'}). Open CRM to review it.`,
      ownerMessage: `Follow-up due soon: "${task.title}" (${task.customerName || 'customer'}).`,
      metadata: { taskId: task.id, customerId: task.customerId, dueAt: task.dueAt, kind: 'due' },
    });
    try { await work.markReminderSent(task.id, 'due'); result.dueSent++; } catch { result.skipped++; }
  }

  for (const task of overdueTasks) {
    const bucket = new Date().toISOString().slice(0, 10); // once per day max
    await publishNotificationSafely({
      eventKey: dueKey(task.id, 'overdue', bucket),
      eventType: 'task.overdue',
      title: 'Follow-up overdue',
      message: `Follow-up "${task.title}" for ${task.customerName || 'a customer'} is overdue.`,
      requiredPermission: 'tasks.read',
      recipientEmployeeIds: [task.assignedEmployeeId],
      resourceType: 'followup_task',
      resourceId: task.id,
      employeeMessage: `Follow-up overdue: "${task.title}" (${task.customerName || 'customer'}). Open CRM to review it.`,
      ownerMessage: `Follow-up overdue: "${task.title}" (${task.customerName || 'customer'}).`,
      metadata: { taskId: task.id, customerId: task.customerId, dueAt: task.dueAt, kind: 'overdue' },
    });
    try { await work.markReminderSent(task.id, 'overdue'); result.overdueSent++; } catch { result.skipped++; }
  }
  return result;
}
