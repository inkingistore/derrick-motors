import { employees } from '../db/employees';
import { sql } from '../db/connection';
import { employeeWhatsAppNumbers, isNumberReadyForCloudApi } from '../db/employee-whatsapp-numbers';
import { notificationWhatsAppDeliveries, type NotificationWhatsAppDelivery } from '../db/notification-whatsapp-deliveries';
import { notifications } from '../db/notifications';
import { normalizeWhatsAppPhone } from '../lib/whatsapp-phone';
import { resolveWhatsAppSenderForPhoneNumberId } from './whatsapp-sender';
import { sendOutbound } from './whatsapp-outbound';

const MAX_ATTEMPTS=5;
const TEMPLATE_NAME=()=>String(process.env.WA_NOTIFICATION_TEMPLATE_NAME||'').trim();
const TEMPLATE_LANGUAGE=()=>String(process.env.WA_NOTIFICATION_TEMPLATE_LANGUAGE||'en').trim()||'en';

/**
 * WhatsApp is an external, less-private channel than the authenticated CRM.
 * Never forward the stored notification title/message: event payloads may
 * contain customer names, phone numbers, loan/payment details or attribution.
 * Keep this copy deliberately generic and safe for an employee's phone lockscreen.
 */
export function buildSafeEmployeeWhatsAppTemplateParameters(eventType: string): { title: string; message: string } {
  const copy: Record<string, { title: string; message: string }> = {
    'lead.created': { title: 'New lead assigned', message: 'A new lead needs your attention. Open Derrick Motors CRM to review it.' },
    'customer.created': { title: 'New customer record', message: 'A customer record needs your attention. Open Derrick Motors CRM to review it.' },
    'vehicle_request.created': { title: 'New vehicle request', message: 'A vehicle request needs your attention. Open Derrick Motors CRM to review it.' },
    'whatsapp.message_received': { title: 'New WhatsApp activity', message: 'A conversation needs your attention. Open Derrick Motors CRM to review it.' },
    'loan.created': { title: 'New loan application', message: 'A loan application needs your attention. Open Derrick Motors CRM to review it.' },
    'loan.status_changed': { title: 'Loan status updated', message: 'A loan record was updated. Open Derrick Motors CRM to review it.' },
    'commission_case.created': { title: 'Commission activity', message: 'A commission record needs your attention. Open Derrick Motors CRM to review it.' },
    'commission_receipt.recorded': { title: 'Finance activity', message: 'A finance record was updated. Open Derrick Motors CRM to review it.' },
    'contract.created': { title: 'Contract activity', message: 'A contract record needs your attention. Open Derrick Motors CRM to review it.' },
    'contract.submitted': { title: 'Contract awaiting review', message: 'A contract needs review. Open Derrick Motors CRM to review it.' },
    'contract.approved': { title: 'Contract status updated', message: 'A contract was approved. Open Derrick Motors CRM to review it.' },
    'contract.rejected': { title: 'Contract status updated', message: 'A contract was rejected. Open Derrick Motors CRM to review it.' },
    'showroom_partnership.created': { title: 'Showroom partnership activity', message: 'A partnership record needs your attention. Open Derrick Motors CRM to review it.' },
    'customer_referral.status_changed': { title: 'Referral status updated', message: 'A referral record was updated. Open Derrick Motors CRM to review it.' },
    'task.assigned': { title: 'New task assigned', message: 'A task has been assigned to you. Open Derrick Motors CRM to review it.' },
    'task.status_changed': { title: 'Task status updated', message: 'A task status was updated. Open Derrick Motors CRM to review it.' },
  };
  return copy[eventType] || { title: 'New Derrick Motors update', message: 'There is a new update for you. Open Derrick Motors CRM to review it.' };
}

async function scheduleRetry(row: NotificationWhatsAppDelivery, code: string, delayMs: number): Promise<'retry'|'failed'> {
  if (row.attemptCount >= MAX_ATTEMPTS) {
    await notificationWhatsAppDeliveries.failed(row.id, code);
    return 'failed';
  }
  await notificationWhatsAppDeliveries.retry(row.id, code, delayMs);
  return 'retry';
}

/** Queue only opted-in employees; no customer or commission details are sent in the template. */
export async function enqueueEmployeeWhatsAppNotification(notificationId:number,employeeId:number):Promise<number|null>{
  const [preference,employee]=await Promise.all([notifications.preferences(employeeId),employees.getById(employeeId)]);
  if(!preference.whatsappEnabled||!employee||employee.status!=='active')return null;
  const phone=normalizeWhatsAppPhone(employee.phone);
  if(phone.length<10||phone.length>15)return null;
  const row=await notificationWhatsAppDeliveries.enqueue({notificationId,employeeId,recipientPhone:phone});
  return row.id;
}

async function deliverClaimed(row:NotificationWhatsAppDelivery):Promise<'sent'|'retry'|'failed'|'ambiguous'|'skipped'>{
  const [employee,preference,notification]=await Promise.all([employees.getById(row.employeeId),notifications.preferences(row.employeeId),notifications.getById(row.notificationId)]);
  if(!employee||employee.status!=='active'||!preference.whatsappEnabled){await notificationWhatsAppDeliveries.failed(row.id,'EMPLOYEE_INACTIVE_OR_CONSENT_DISABLED');return 'skipped';}
  const currentPhone=normalizeWhatsAppPhone(employee.phone);
  if(!currentPhone||currentPhone!==row.recipientPhone){await notificationWhatsAppDeliveries.failed(row.id,'EMPLOYEE_PHONE_CHANGED_REQUEUE_REQUIRED');return 'failed';}
  if(!notification){await notificationWhatsAppDeliveries.failed(row.id,'NOTIFICATION_NOT_FOUND');return 'failed';}

  const templateName=TEMPLATE_NAME(),language=TEMPLATE_LANGUAGE();
  if(!templateName){return scheduleRetry(row,'WA_NOTIFICATION_TEMPLATE_NOT_CONFIGURED',15*60*1000);}
  const approved=await sql.get<{status:string;parameter_count:number}>(`SELECT status,parameter_count FROM whatsapp_templates WHERE name=? AND language=?`,[templateName,language]);
  if(!approved||String(approved.status).toUpperCase()!=='APPROVED'||Number(approved.parameter_count)!==2){return scheduleRetry(row,'WA_NOTIFICATION_TEMPLATE_NOT_APPROVED_OR_PARAMETER_MISMATCH',30*60*1000);}

  const senders=await employeeWhatsAppNumbers.listAll();
  // Employee personal numbers are recipients, never sender identities. Only a
  // connected shared Derrick Motors number may originate notification messages.
  const sender=senders.find((n)=>n.employeeId===null&&isNumberReadyForCloudApi(n));
  if(!sender){return scheduleRetry(row,'WA_SHARED_SENDER_NOT_READY',15*60*1000);}
  const resolved=await resolveWhatsAppSenderForPhoneNumberId(sender.phoneNumberId);
  if(!resolved.ok){return scheduleRetry(row,resolved.code,15*60*1000);}

  const safeCopy=buildSafeEmployeeWhatsAppTemplateParameters(notification.eventType);
  const safeTitle=safeCopy.title;
  const safeMessage=safeCopy.message;
  const idempotencyKey=`employee-notification:${row.notificationId}:${row.employeeId}:attempt:${row.attemptCount}`;
  try{
    const result=await sendOutbound({
      idempotencyKey,sourceKind:'system',sourceRef:`notification:${row.notificationId}`,phoneNumberId:sender.phoneNumberId,
      employeeId:row.employeeId,toPhone:row.recipientPhone,kind:'template',accessToken:resolved.token,
      payload:{type:'template',template:{name:templateName,language:{code:language},components:[{type:'body',parameters:[{type:'text',text:safeTitle},{type:'text',text:safeMessage}]}]}},
    });
    const wamid=String(result.intent.providerMessageId||'').trim();
    if(result.ambiguous||!wamid){await notificationWhatsAppDeliveries.failed(row.id,'WHATSAPP_SEND_OUTCOME_AMBIGUOUS','AMBIGUOUS');return 'ambiguous';}
    if(result.sent){await notificationWhatsAppDeliveries.sent(row.id,sender.phoneNumberId,templateName,language,wamid);return 'sent';}
    await notificationWhatsAppDeliveries.failed(row.id,'WHATSAPP_SEND_NOT_ACCEPTED');return 'failed';
  }catch(error){
    const err=error as {preHandoff?:boolean;retryable?:boolean;code?:string;message?:string};
    const code=String(err.code||err.message||'WHATSAPP_NOTIFICATION_SEND_FAILED').replace(/EA[A-Za-z0-9]{10,}/g,'[redacted]').slice(0,100);
    if(err.preHandoff&&err.retryable&&row.attemptCount<MAX_ATTEMPTS){const delay=Math.min(60*60*1000,30_000*Math.pow(2,Math.max(0,row.attemptCount-1)));await notificationWhatsAppDeliveries.retry(row.id,code,delay);return 'retry';}
    await notificationWhatsAppDeliveries.failed(row.id,code,err.preHandoff?'FAILED':'AMBIGUOUS');return err.preHandoff?'failed':'ambiguous';
  }
}

export async function dispatchEmployeeWhatsAppNotification(deliveryId:number):Promise<string>{
  const row=await notificationWhatsAppDeliveries.claim(deliveryId); if(!row)return 'not_due_or_claimed'; return deliverClaimed(row);
}

/** Bounded recovery pass. Ambiguous handoffs are never retried automatically. */
export async function recoverEmployeeWhatsAppNotifications(limit=20):Promise<{processed:number;sent:number;retry:number;failed:number;ambiguous:number}>{
  const due=await notificationWhatsAppDeliveries.due(limit); const summary={processed:0,sent:0,retry:0,failed:0,ambiguous:0};
  for(const item of due){const row=await notificationWhatsAppDeliveries.claim(item.id);if(!row)continue;summary.processed++;const result=await deliverClaimed(row);if(result==='sent')summary.sent++;else if(result==='retry')summary.retry++;else if(result==='ambiguous')summary.ambiguous++;else if(result==='failed')summary.failed++;}
  return summary;
}
