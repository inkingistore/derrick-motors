import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireAdmin } from '../middleware/require-admin';
import { sql } from '../db/connection';
import { activity } from '../db/activity';
import { newPublicId } from '../services/crm-identity';
import { bodyOf, optionalEnum, optionalInt, optionalText, requireEnum, requireText, rejectUnknownFields, ValidationError } from '../services/crm-validation';

export const showroomPartnershipsRouter = Router();
const PARTNER_STATUSES = ['pending', 'active', 'suspended', 'ended'] as const;
const REFERRAL_STATUSES = ['sent', 'accepted', 'visit_confirmed', 'purchase_confirmed', 'declined', 'expired'] as const;
function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try { await fn(req, res); }
    catch (error) {
      if (error instanceof ValidationError) return void res.status(400).json({ error: error.message, field: error.field });
      next(error);
    }
  };
}
function id(value: unknown, field = 'id'): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new ValidationError(`${field} must be a positive integer`, field);
  return n;
}

// Partnership is an agreement attached to an existing dealer; no duplicate showroom entity.
showroomPartnershipsRouter.get('/partnerships', requireAdmin, handle(async (_req, res) => {
  const rows = await sql.all(`SELECT p.*, d.name AS dealer_name, d.phone AS dealer_phone, d.whatsapp AS dealer_whatsapp
    FROM showroom_partnerships p JOIN dealers d ON d.id=p.dealer_id WHERE p.archived_at IS NULL ORDER BY p.created_at DESC`);
  res.json({ partnerships: rows });
}));

showroomPartnershipsRouter.post('/partnerships', requireAdmin, handle(async (req, res) => {
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['dealerId', 'status', 'partnerSharePct', 'protectionDays', 'agreementReference', 'agreementNotes']);
  const dealerId = id(body.dealerId, 'dealerId');
  const dealer = await sql.get('SELECT id FROM dealers WHERE id=? AND archived_at IS NULL', [dealerId]);
  if (!dealer) return void res.status(404).json({ error: 'Dealer not found' });
  const existing = await sql.get("SELECT id FROM showroom_partnerships WHERE dealer_id=? AND status IN ('pending','active','suspended')", [dealerId]);
  if (existing) return void res.status(409).json({ error: 'A partnership record already exists for this showroom' });
  const share = body.partnerSharePct === undefined ? 20 : id(body.partnerSharePct, 'partnerSharePct');
  if (share > 100) throw new ValidationError('partnerSharePct cannot exceed 100', 'partnerSharePct');
  const protectionDays = optionalInt(body.protectionDays, 'protectionDays');
  if (protectionDays !== null && protectionDays < 1) throw new ValidationError('protectionDays must be positive', 'protectionDays');
  const status = optionalEnum(PARTNER_STATUSES, body.status, 'status') ?? 'pending';
  const publicId = newPublicId('prt');
  const rowId = await sql.insert(`INSERT INTO showroom_partnerships
    (public_id,dealer_id,status,partner_share_pct,protection_days,agreement_reference,agreement_notes)
    VALUES (?,?,?,?,?,?,?)`, [publicId,dealerId,status,share,protectionDays,optionalText(body.agreementReference,'agreementReference',200),optionalText(body.agreementNotes,'agreementNotes',3000)]);
  const partnership = await sql.get('SELECT * FROM showroom_partnerships WHERE id=?', [rowId]);
  await activity.log({ subjectType: 'showroom_partnership', subjectId: Number(rowId), actor: 'admin', action: 'showroom_partnership_created', toState: status, detail: { dealerId, partnerSharePct: share, protectionDays } });
  res.status(201).json({ partnership });
}));

showroomPartnershipsRouter.patch('/partnerships/:id/status', requireAdmin, handle(async (req, res) => {
  const partnershipId = id(req.params.id);
  const body = bodyOf(req.body); rejectUnknownFields(body, ['status', 'agreementReference', 'agreementNotes', 'protectionDays']);
  const status = requireEnum(PARTNER_STATUSES, body.status, 'status');
  const current = await sql.get<{id:number}>('SELECT id FROM showroom_partnerships WHERE id=? AND archived_at IS NULL', [partnershipId]);
  if (!current) return void res.status(404).json({ error: 'Partnership not found' });
  const protectionDays = body.protectionDays === undefined ? undefined : optionalInt(body.protectionDays, 'protectionDays');
  if (protectionDays !== undefined && protectionDays !== null && protectionDays < 1) throw new ValidationError('protectionDays must be positive', 'protectionDays');
  await sql.run(`UPDATE showroom_partnerships SET status=?, agreement_reference=COALESCE(?,agreement_reference),
    agreement_notes=COALESCE(?,agreement_notes), protection_days=COALESCE(?,protection_days),
    accepted_at=CASE WHEN ?='active' AND accepted_at IS NULL THEN ${sql.nowExpr} ELSE accepted_at END,
    updated_at=${sql.nowExpr} WHERE id=?`, [status,optionalText(body.agreementReference,'agreementReference',200),optionalText(body.agreementNotes,'agreementNotes',3000),protectionDays ?? null,status,partnershipId]);
  await activity.log({ subjectType: 'showroom_partnership', subjectId: partnershipId, actor: 'admin', action: 'showroom_partnership_status_changed', toState: status });
  res.json({ partnership: await sql.get('SELECT * FROM showroom_partnerships WHERE id=?', [partnershipId]) });
}));

showroomPartnershipsRouter.get('/referrals', requireAdmin, handle(async (req, res) => {
  const status = optionalEnum(REFERRAL_STATUSES, req.query.status, 'status');
  const where = status ? 'WHERE r.status=? AND r.archived_at IS NULL' : 'WHERE r.archived_at IS NULL';
  const rows = await sql.all(`SELECT r.*, c.name AS customer_name, c.phone AS customer_phone, d.name AS dealer_name
    FROM customer_referrals r JOIN customers c ON c.id=r.customer_id JOIN dealers d ON d.id=r.dealer_id ${where}
    ORDER BY r.created_at DESC`, status ? [status] : []);
  res.json({ referrals: rows });
}));

showroomPartnershipsRouter.post('/referrals', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can approve and send a showroom referral' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['customerId','partnershipId','vehicleInterest','quotedPriceRwf']);
  const customerId = id(body.customerId, 'customerId');
  const partnershipId = id(body.partnershipId, 'partnershipId');
  const customer = await sql.get<{id:number;source_review_status:string;showroom_help_required:number;showroom_help_approved_at:string|null}>('SELECT id,source_review_status,showroom_help_required,showroom_help_approved_at FROM customers WHERE id=? AND archived_at IS NULL', [customerId]);
  if (!customer) return void res.status(404).json({ error: 'Customer not found' });
  if (customer.source_review_status !== 'approved') return void res.status(409).json({ error: 'Owner must approve the customer source before referral' });
  if (!customer.showroom_help_required || !customer.showroom_help_approved_at) return void res.status(409).json({ error: 'Owner must confirm that showroom assistance is needed before referral' });
  const partnership = await sql.get<{id:number;dealer_id:number;status:string;protection_days:number|null}>('SELECT id,dealer_id,status,protection_days FROM showroom_partnerships WHERE id=? AND archived_at IS NULL', [partnershipId]);
  if (!partnership) return void res.status(404).json({ error: 'Partnership not found' });
  if (partnership.status !== 'active') return void res.status(409).json({ error: 'Only active showroom partners can receive referrals' });
  const quoted = optionalInt(body.quotedPriceRwf, 'quotedPriceRwf');
  if (quoted !== null && quoted < 0) throw new ValidationError('quotedPriceRwf cannot be negative', 'quotedPriceRwf');
  const sentBy = session.isAdmin ? 'admin' : session.employeeId ? `employee:${session.employeeId}` : 'admin';
  const referralCode = `DM-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2,7).toUpperCase()}`;
  const protectionExpiresAt = partnership.protection_days === null
    ? null
    : new Date(Date.now() + partnership.protection_days * 24 * 60 * 60 * 1000).toISOString();
  const rowId = await sql.insert(`INSERT INTO customer_referrals
    (public_id,customer_id,dealer_id,partnership_id,referral_code,sent_by,owner_approved_by,owner_approved_at,vehicle_interest,quoted_price_rwf,protection_expires_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [newPublicId('ref'),customerId,partnership.dealer_id,partnershipId,referralCode,sentBy,'owner',new Date().toISOString(),optionalText(body.vehicleInterest,'vehicleInterest',300),quoted,protectionExpiresAt]);
  await activity.log({ subjectType: 'customer_referral', subjectId: Number(rowId), actor: sentBy, action: 'customer_referral_created', toState: 'sent', detail: { customerId, dealerId: partnership.dealer_id, partnershipId, referralCode } });
  res.status(201).json({ referral: await sql.get('SELECT * FROM customer_referrals WHERE id=?', [rowId]) });
}));

showroomPartnershipsRouter.patch('/referrals/:id/status', requireAdmin, handle(async (req, res) => {
  const referralId = id(req.params.id);
  const body = bodyOf(req.body); rejectUnknownFields(body, ['status','confirmationNote']);
  const next = requireEnum(REFERRAL_STATUSES, body.status, 'status');
  const note = optionalText(body.confirmationNote, 'confirmationNote', 2000);
  const current = await sql.get<{id:number;status:string}>('SELECT id,status FROM customer_referrals WHERE id=? AND archived_at IS NULL', [referralId]);
  if (!current) return void res.status(404).json({ error: 'Referral not found' });
  const allowed: Record<string,string[]> = { sent:['accepted','declined','expired'], accepted:['visit_confirmed','declined','expired'], visit_confirmed:['purchase_confirmed','declined'], purchase_confirmed:[], declined:[], expired:[] };
  if (!allowed[current.status]?.includes(next)) throw new ValidationError(`Cannot change referral from ${current.status} to ${next}`, 'status');
  if ((next === 'visit_confirmed' || next === 'purchase_confirmed') && !note) throw new ValidationError('A confirmation note is required for this milestone', 'confirmationNote');
  const stamp = next === 'accepted' ? 'accepted_at' : next === 'visit_confirmed' ? 'visit_confirmed_at' : next === 'purchase_confirmed' ? 'purchase_confirmed_at' : null;
  await sql.run(`UPDATE customer_referrals SET status=?, confirmation_note=COALESCE(?,confirmation_note), ${stamp ? `${stamp}=${sql.nowExpr},` : ''} updated_at=${sql.nowExpr} WHERE id=?`, [next,note,referralId]);
  await activity.log({ subjectType: 'customer_referral', subjectId: referralId, actor: 'admin', action: 'customer_referral_status_changed', fromState: current.status, toState: next, detail: { confirmationNote: note } });
  res.json({ referral: await sql.get('SELECT * FROM customer_referrals WHERE id=?', [referralId]) });
}));
