import { Router } from 'express';
import { requireAdmin } from '../middleware/require-admin';
import { notifications } from '../db/notifications';
import { employees } from '../db/employees';
import { normalizeWhatsAppPhone } from '../lib/whatsapp-phone';
import { sql } from '../db/connection';
import { employeeWhatsAppNumbers, isNumberReadyForCloudApi } from '../db/employee-whatsapp-numbers';

export const notificationsRouter = Router();
function identity(req:any): {type:'owner'|'employee'; id:string; employeeId:number|null} {
  const s=req.session||{};
  return s.isAdmin ? {type:'owner',id:'owner',employeeId:null} : {type:'employee',id:String(Number(s.employeeId)),employeeId:Number(s.employeeId)};
}
notificationsRouter.get('/',requireAdmin,async(req,res)=>{
  try { const who=identity(req); const afterId=Number(req.query.afterId||0); const items=await notifications.list(who.type,who.id,{afterId:Number.isSafeInteger(afterId)&&afterId>0?afterId:0,limit:Number(req.query.limit)||30,unreadOnly:req.query.unreadOnly==='true'}); return res.json({notifications:items,unreadCount:await notifications.unreadCount(who.type,who.id)}); }
  catch(err){ console.error('[notifications.list]',(err as Error).message); return res.status(500).json({error:'Could not load notifications'}); }
});
notificationsRouter.patch('/:id/read',requireAdmin,async(req,res)=>{
  const id=Number(req.params.id); if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'Invalid notification id'});
  try { const who=identity(req); const changed=await notifications.markRead(id,who.type,who.id); return res.json({ok:true,changed,unreadCount:await notifications.unreadCount(who.type,who.id)}); }
  catch(err){ console.error('[notifications.read]',(err as Error).message); return res.status(500).json({error:'Could not update notification'}); }
});
notificationsRouter.post('/read-all',requireAdmin,async(req,res)=>{
  try { const who=identity(req); const count=await notifications.markAllRead(who.type,who.id); return res.json({ok:true,updated:count,unreadCount:0}); }
  catch(err){ console.error('[notifications.read-all]',(err as Error).message); return res.status(500).json({error:'Could not update notifications'}); }
});
/** Owner-only preflight: expose readiness and aggregate delivery counts, never secrets or recipient numbers. */
notificationsRouter.get('/whatsapp-readiness',requireAdmin,async(req,res)=>{
  const session=(req as any).session||{};
  if(!session.isAdmin)return res.status(403).json({error:'Only the owner can view WhatsApp notification readiness'});
  try{
    const templateName=String(process.env.WA_NOTIFICATION_TEMPLATE_NAME||'').trim();
    const templateLanguage=String(process.env.WA_NOTIFICATION_TEMPLATE_LANGUAGE||'en').trim()||'en';
    const template=templateName?await sql.get<{status:string;parameter_count:number}>(
      'SELECT status,parameter_count FROM whatsapp_templates WHERE name=? AND language=?',[templateName,templateLanguage],
    ):null;
    const numbers=await employeeWhatsAppNumbers.listAll();
    const sharedSender=numbers.find((number)=>number.employeeId===null&&isNumberReadyForCloudApi(number));
    const senderReady=Boolean(sharedSender?.metaAccessTokenStored);
    const counts=await sql.all<{status:string;count:number}>(
      'SELECT status,COUNT(*) AS count FROM employee_notification_whatsapp_deliveries GROUP BY status',
    );
    const deliveryCounts:Record<string,number>={PENDING:0,PROCESSING:0,SENT:0,DELIVERED:0,READ:0,FAILED:0,AMBIGUOUS:0};
    for(const row of counts){const key=String(row.status||'').toUpperCase();if(key in deliveryCounts)deliveryCounts[key]=Number(row.count||0);}
    const recipientStats=await sql.get<{opted_in:number;missing_phone:number}>(
      `SELECT COUNT(*) AS opted_in,
        SUM(CASE WHEN e.phone IS NULL OR TRIM(e.phone)='' THEN 1 ELSE 0 END) AS missing_phone
       FROM employee_notification_preferences p JOIN employees e ON e.id=p.employee_id
       WHERE p.whatsapp_enabled=1 AND e.status='active'`,
    );
    const templateApproved=Boolean(template&&String(template.status).toUpperCase()==='APPROVED'&&Number(template.parameter_count)===2);
    // This is a local configuration preflight only. It deliberately does not
    // call Meta, send a test message, or claim that webhook subscription works.
    const webhookVerificationConfigured=Boolean(String(process.env.WA_VERIFY_TOKEN||'').trim());
    const webhookSignatureConfigured=Boolean(String(process.env.WA_APP_SECRET||'').trim());
    const publicWebhookUrlConfigured=Boolean(String(process.env.PUBLIC_BASE_URL||process.env.SITE_URL||'').trim());
    const cronSecretConfigured=Boolean(String(process.env.CRON_SECRET||'').trim());
    const sendReady=templateApproved&&senderReady;
    const webhookReady=webhookVerificationConfigured&&webhookSignatureConfigured&&publicWebhookUrlConfigured;
    const recoveryReady=cronSecretConfigured;
    const checks={
      templateConfigured:Boolean(templateName),templateApproved,sharedSenderReady:senderReady,
      webhookVerificationConfigured,webhookSignatureConfigured,publicWebhookUrlConfigured,cronSecretConfigured,
    };
    return res.json({
      ok:true,ready:sendReady&&webhookReady&&recoveryReady,sendReady,webhookReady,recoveryReady,checks,
      template:{nameConfigured:Boolean(templateName),language:templateLanguage,status:template?.status||'NOT_FOUND',parameterCount:template?Number(template.parameter_count):null},
      sharedSender:{ready:senderReady,configured:Boolean(sharedSender),tokenStored:Boolean(sharedSender?.metaAccessTokenStored)},
      webhook:{verificationConfigured:webhookVerificationConfigured,signatureVerificationConfigured:webhookSignatureConfigured,publicUrlConfigured:publicWebhookUrlConfigured,subscriptionStatus:'NOT_VERIFIED_BY_LOCAL_PREFLIGHT'},
      recovery:{cronSecretConfigured,endpoint:'/api/cron/employee-notifications',note:'A GitHub Actions workflow is provided for five-minute recovery checks; it is not active until repository variables/secrets are configured and the workflow is deployed. Local preflight cannot verify scheduler execution.'},
      recipients:{activeOptedInEmployees:Number(recipientStats?.opted_in||0),optedInEmployeesMissingPhone:Number(recipientStats?.missing_phone||0)},
      deliveries:deliveryCounts,
      ownerWhatsApp:{configured:false,note:'Owner receives all in-app notifications. A separate owner WhatsApp destination and explicit opt-in are not configured.'},
    });
  }catch(error){
    console.error('[notifications.whatsapp-readiness]',(error as Error).message);
    return res.status(500).json({error:'Could not inspect WhatsApp notification readiness'});
  }
});

notificationsRouter.get('/preferences',requireAdmin,async(req,res)=>{
  const who=identity(req); if(!who.employeeId)return res.json({whatsappEnabled:false,editable:false});
  try { const employee=await employees.getById(who.employeeId); const phone=normalizeWhatsAppPhone(employee?.phone); return res.json({...await notifications.preferences(who.employeeId),editable:true,hasPhone:phone.length>=10&&phone.length<=15}); }
  catch(err){ console.error('[notifications.preferences]',(err as Error).message); return res.status(500).json({error:'Could not load notification preferences'}); }
});
notificationsRouter.put('/preferences',requireAdmin,async(req,res)=>{
  const who=identity(req); if(!who.employeeId)return res.status(400).json({error:'Owner preferences are not employee preferences'});
  if(typeof req.body?.whatsappEnabled!=='boolean')return res.status(400).json({error:'whatsappEnabled must be a boolean'});
  try { if(req.body.whatsappEnabled){const employee=await employees.getById(who.employeeId);const phone=normalizeWhatsAppPhone(employee?.phone);if(phone.length<10||phone.length>15)return res.status(400).json({error:'Add a valid WhatsApp number to your employee profile before enabling WhatsApp notifications'});} await notifications.setWhatsAppPreference(who.employeeId,req.body.whatsappEnabled); return res.json({ok:true,...await notifications.preferences(who.employeeId)}); }
  catch(err){ console.error('[notifications.preferences.update]',(err as Error).message); return res.status(500).json({error:'Could not save notification preferences'}); }
});

/** Durable SSE stream scoped to the authenticated recipient. */
notificationsRouter.get('/events',requireAdmin,async(req,res)=>{
  const who=identity(req);
  res.setHeader('Content-Type','text/event-stream'); res.setHeader('Cache-Control','no-cache, no-transform'); res.setHeader('Connection','keep-alive'); res.setHeader('X-Accel-Buffering','no'); res.flushHeaders?.();
  let closed=false; let timer:NodeJS.Timeout|null=null; let heartbeat:NodeJS.Timeout|null=null; let lifetime:NodeJS.Timeout|null=null;
  const write=(chunk:string)=>{if(closed)return false;try{res.write(chunk);return true;}catch{cleanup();return false;}};
  function cleanup(){if(closed)return;closed=true;if(timer)clearTimeout(timer);if(heartbeat)clearInterval(heartbeat);if(lifetime)clearTimeout(lifetime);try{res.end();}catch{}}
  req.on('close',cleanup);
  const requested=String(req.query.lastEventId||req.headers['last-event-id']||'').trim();
  let cursor=/^\d+$/.test(requested)?Number(requested):await notifications.latestId(who.type,who.id).catch(()=>0);
  write('retry: 3000\n\n'); write(`id: ${cursor}\nevent: ready\ndata: ${JSON.stringify({cursor})}\n\n`);
  const poll=async()=>{if(closed)return;try{const items=await notifications.after(who.type,who.id,cursor,50);for(const item of items){cursor=item.id;if(!write(`id: ${item.id}\ndata: ${JSON.stringify(item)}\n\n`))return;}}catch(err){write(`event: warning\ndata: ${JSON.stringify({message:'Notification feed temporarily unavailable'})}\n\n`);}if(!closed)timer=setTimeout(poll,1500);};
  heartbeat=setInterval(()=>write(': heartbeat\n\n'),15000);
  lifetime=setTimeout(()=>{write('event: bye\ndata: {}\n\n');cleanup();},55000);
  timer=setTimeout(poll,100);
});
