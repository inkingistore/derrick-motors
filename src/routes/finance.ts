import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireAdmin } from '../middleware/require-admin';
import { sql } from '../db/connection';
import { activity } from '../db/activity';
import { newPublicId } from '../services/crm-identity';
import { bodyOf, optionalInt, optionalText, ValidationError, rejectUnknownFields, requireText } from '../services/crm-validation';

export const financeRouter = Router();
function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try { await fn(req, res); }
    catch (error) {
      if (error instanceof ValidationError) return void res.status(400).json({ error: error.message, field: error.field });
      next(error);
    }
  };
}
function positiveId(value: unknown, field: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new ValidationError(`${field} must be a positive integer`, field);
  return n;
}
function money(value: unknown, field: string, allowZero = false): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || (allowZero ? n < 0 : n <= 0)) throw new ValidationError(`${field} must be a ${allowZero ? 'non-negative' : 'positive'} whole RWF amount`, field);
  return n;
}
function percentage(value: unknown, field: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 100) throw new ValidationError(`${field} must be a whole percentage from 0 to 100`, field);
  return n;
}

financeRouter.get('/summary', requireAdmin, handle(async (_req, res) => {
  const row = await sql.get<Record<string, number>>(`SELECT
    COALESCE((SELECT SUM(amount_rwf) FROM commission_receipts),0) AS received_rwf,
    COALESCE((SELECT SUM(expected_commission_rwf) FROM commission_cases WHERE status IN ('expected','partially_received')),0) AS expected_rwf,
    COALESCE((SELECT SUM(amount_rwf) FROM commission_payouts WHERE payout_type='showroom_partner' AND status IN ('pending','approved')),0) AS partner_payable_rwf,
    COALESCE((SELECT SUM(amount_rwf) FROM commission_payouts WHERE payout_type='referrer_reward' AND status IN ('pending','approved')),0) AS referrer_payable_rwf,
    COALESCE((SELECT SUM(amount_rwf) FROM commission_receipts),0)
      - COALESCE((SELECT SUM(amount_rwf) FROM commission_payouts WHERE status IN ('pending','approved','paid')),0) AS net_after_payouts_rwf,
    COALESCE((SELECT SUM(CASE WHEN COALESCE(c.expected_commission_rwf,0) > COALESCE((SELECT SUM(r.amount_rwf) FROM commission_receipts r WHERE r.case_id=c.id),0) THEN COALESCE(c.expected_commission_rwf,0) - COALESCE((SELECT SUM(r.amount_rwf) FROM commission_receipts r WHERE r.case_id=c.id),0) ELSE 0 END) FROM commission_cases c WHERE c.status IN ('expected','partially_received')),0) AS outstanding_expected_rwf`);
  res.json({ summary: row || {} });
}));

financeRouter.get('/cases', requireAdmin, handle(async (req, res) => {
  const status = optionalText(req.query.status, 'status', 40);
  const rows = await sql.all(`SELECT cc.*, c.name AS customer_name, c.phone AS customer_phone, d.name AS dealer_name,
      COALESCE((SELECT SUM(r.amount_rwf) FROM commission_receipts r WHERE r.case_id=cc.id),0) AS received_rwf
    FROM commission_cases cc JOIN customers c ON c.id=cc.customer_id
    LEFT JOIN dealers d ON d.id=cc.dealer_id
    WHERE cc.archived_at IS NULL ${status ? 'AND cc.status=?' : ''} ORDER BY cc.created_at DESC`, status ? [status] : []);
  res.json({ cases: rows });
}));

financeRouter.post('/cases', requireAdmin, handle(async (req, res) => {
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['customerId','referralId','dealerId','vehicleDescription','salePriceRwf','expectedCommissionRwf','notes','loanId']);
  const customerId = positiveId(body.customerId, 'customerId');
  const customer = await sql.get<any>('SELECT id,referrer_name,referrer_phone,source_type,source_review_status FROM customers WHERE id=? AND archived_at IS NULL', [customerId]);
  if (!customer) return void res.status(404).json({ error: 'Customer not found' });
  if (customer.source_review_status !== 'approved') return void res.status(409).json({ error: 'Owner must approve the customer source before creating a commission case' });
  const referralId = body.referralId == null ? null : positiveId(body.referralId, 'referralId');
  const referral = referralId ? await sql.get<{id:number;customer_id:number;dealer_id:number;status:string;owner_approved_at:string|null}>('SELECT id,customer_id,dealer_id,status,owner_approved_at FROM customer_referrals WHERE id=? AND archived_at IS NULL', [referralId]) : undefined;
  if (referralId && (!referral || referral.customer_id !== customerId)) return void res.status(400).json({ error: 'Referral does not belong to this customer' });
  if (referral && referral.status !== 'purchase_confirmed') return void res.status(409).json({ error: 'A commission case linked to a referral requires purchase confirmation' });
  if (referral && !referral.owner_approved_at) return void res.status(409).json({ error: 'The showroom referral must be owner-approved' });
  const dealerId = body.dealerId == null ? referral?.dealer_id ?? null : positiveId(body.dealerId, 'dealerId');
  // Optional link to a loan application. Prevents duplicate commission cases
  // for the same loan and keeps the loan↔commission relationship reliable.
  let loanId: number | null = null;
  if (body.loanId != null && body.loanId !== '') {
    loanId = positiveId(body.loanId, 'loanId');
    const loan = await sql.get<{ id: number; customer_id: number; vehicle_description: string | null; archived_at: string | null }>(
      'SELECT id, customer_id, vehicle_description, archived_at FROM loan_applications WHERE id=?', [loanId]
    );
    if (!loan || loan.archived_at) return void res.status(404).json({ error: 'Loan application not found' });
    if (loan.customer_id !== customerId) return void res.status(400).json({ error: 'Loan does not belong to this customer' });
    const existing = await sql.get<{ id: number }>('SELECT id FROM commission_cases WHERE loan_id=? AND archived_at IS NULL', [loanId]);
    if (existing) return void res.status(409).json({ error: 'A commission case already exists for this loan', caseId: existing.id });
    if (!body.vehicleDescription && loan.vehicle_description) body.vehicleDescription = loan.vehicle_description;
  }
  const vehicle = requireText(body.vehicleDescription, 'vehicleDescription', 300);
  const salePrice = body.salePriceRwf == null ? null : money(body.salePriceRwf, 'salePriceRwf', true);
  const expected = body.expectedCommissionRwf == null ? null : money(body.expectedCommissionRwf, 'expectedCommissionRwf', true);
  // Derrick Motors' standard showroom partner share is 20%. The owner still
  // explicitly approves the case terms before any receipt can be recorded,
  // and may change the rate for a documented case-specific agreement.
  const partnerPct = dealerId ? 20 : 0;
  const refName = customer.referrer_name || null;
  const refPhone = customer.referrer_phone || null;
  const id = await sql.insert(`INSERT INTO commission_cases
    (public_id,customer_id,referral_id,dealer_id,loan_id,status,vehicle_description,sale_price_rwf,expected_commission_rwf,partner_share_pct,referrer_compensation_type,referrer_name,referrer_phone,notes)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [newPublicId('com'),customerId,referralId,dealerId,loanId,'expected',vehicle,salePrice,expected,partnerPct,'none',refName,refPhone,optionalText(body.notes,'notes',2000)]);
  await activity.log({ subjectType: 'commission_case', subjectId: Number(id), actor: 'admin', action: 'commission_case_created', toState: 'expected', detail: { customerId, referralId, dealerId, expectedCommissionRwf: expected } });
  res.status(201).json({ commissionCase: await sql.get('SELECT * FROM commission_cases WHERE id=?', [id]) });
}));

/** Only the owner may approve a case's referrer compensation terms. */
financeRouter.patch('/cases/:id/owner-approval', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can approve commission and referrer share terms' });
  const caseId = positiveId(req.params.id, 'id');
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['compensationType', 'sharePct', 'fixedAmountRwf', 'partnerSharePct', 'agreementNote']);
  const type = requireText(body.compensationType, 'compensationType', 30);
  if (!['none', 'percentage_of_net', 'fixed_total'].includes(type)) throw new ValidationError('compensationType must be none, percentage_of_net or fixed_total', 'compensationType');
  const current = await sql.get<any>(`SELECT cc.*, c.source_review_status, c.referrer_name AS verified_referrer_name, c.referrer_phone AS verified_referrer_phone
    FROM commission_cases cc JOIN customers c ON c.id=cc.customer_id WHERE cc.id=? AND cc.archived_at IS NULL`, [caseId]);
  if (!current) return void res.status(404).json({ error: 'Commission case not found' });
  if (body.partnerSharePct === undefined) throw new ValidationError('Set the showroom partner share for this case explicitly', 'partnerSharePct');
  const partnerPct = percentage(body.partnerSharePct, 'partnerSharePct');
  let sharePct: number | null = null;
  let fixedAmount: number | null = null;
  if (type === 'percentage_of_net') {
    sharePct = positiveId(body.sharePct, 'sharePct');
    if (sharePct > 100) throw new ValidationError('Referrer share cannot exceed 100%', 'sharePct');
  } else if (type === 'fixed_total') {
    fixedAmount = money(body.fixedAmountRwf, 'fixedAmountRwf');
  }
  await sql.tx(async () => {
    // Lock the case while checking receipt history and changing approved terms.
    // Receipt posting takes the same lock, so terms cannot change concurrently
    // with the first receipt and then retroactively alter its payout calculation.
    const lockClause = sql.engine === 'postgres' ? ' FOR UPDATE' : '';
    const locked = await sql.get<any>(`SELECT cc.*, c.source_review_status, c.referrer_name AS verified_referrer_name, c.referrer_phone AS verified_referrer_phone
      FROM commission_cases cc JOIN customers c ON c.id=cc.customer_id WHERE cc.id=? AND cc.archived_at IS NULL${lockClause}`, [caseId]);
    if (!locked) throw new ValidationError('Commission case no longer exists');
    const receiptCount = await sql.get<{count:number}>('SELECT COUNT(*) AS count FROM commission_receipts WHERE case_id=?', [caseId]);
    if (Number(receiptCount?.count || 0) > 0) throw new ValidationError('Referrer terms cannot be changed after the first commission receipt. Create an audited adjustment instead.');
    if (type !== 'none' && (!locked.verified_referrer_name || locked.source_review_status !== 'approved')) throw new ValidationError('A verified referrer is required before approving a share');
    if (type === 'fixed_total') {
      if (locked.expected_commission_rwf == null) throw new ValidationError('A fixed total share requires an expected commission amount');
      const partnerNetExpected = Math.floor(Number(locked.expected_commission_rwf) * (100 - partnerPct) / 100);
      if (fixedAmount! > partnerNetExpected) throw new ValidationError('Fixed referrer share cannot exceed the expected commission after showroom partner share', 'fixedAmountRwf');
    }
    await sql.run(`UPDATE commission_cases SET partner_share_pct=?, referrer_compensation_type=?, referrer_share_pct=?, referrer_fixed_rwf=?,
      referrer_agreement_note=?, owner_approved_by='owner', owner_approved_at=${sql.nowExpr}, updated_at=${sql.nowExpr} WHERE id=?`,
      [partnerPct, type, sharePct, fixedAmount, optionalText(body.agreementNote, 'agreementNote', 2000), caseId]);
  });
  await activity.log({ subjectType: 'commission_case', subjectId: caseId, actor: 'owner', action: 'commission_referrer_terms_approved', detail: { partnerSharePct: partnerPct, compensationType: type, sharePct, fixedAmountRwf: fixedAmount } });
  res.json({ commissionCase: await sql.get('SELECT * FROM commission_cases WHERE id=?', [caseId]) });
}));

financeRouter.post('/cases/:id/receipts', requireAdmin, handle(async (req, res) => {
  const caseId = positiveId(req.params.id, 'id');
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['amountRwf','receivedAt','paymentReference','receivedFrom','evidenceNote']);
  const amount = money(body.amountRwf, 'amountRwf');
  const receivedAt = requireText(body.receivedAt, 'receivedAt', 40);
  if (Number.isNaN(Date.parse(receivedAt))) throw new ValidationError('receivedAt must be a valid date', 'receivedAt');
  const reference = requireText(body.paymentReference, 'paymentReference', 120);
  const commissionCase = await sql.get<any>('SELECT * FROM commission_cases WHERE id=? AND archived_at IS NULL', [caseId]);
  if (!commissionCase) return void res.status(404).json({ error: 'Commission case not found' });
  if (!commissionCase.owner_approved_at) return void res.status(409).json({ error: 'Owner approval is required before recording a commission receipt' });
  const session = (req as any).session || {};
  const actor = session.isAdmin ? 'admin' : `employee:${session.employeeId}`;
  let receiptId = 0;
  await sql.tx(async () => {
    // Serialize receipt posting per commission case. Without this row lock two
    // concurrent requests can both read the same outstanding balance and
    // collectively record more than the approved expected commission.
    const lockClause = sql.engine === 'postgres' ? ' FOR UPDATE' : '';
    const lockedCase = await sql.get<any>(`SELECT * FROM commission_cases WHERE id=? AND archived_at IS NULL${lockClause}`, [caseId]);
    if (!lockedCase || !lockedCase.owner_approved_at) throw new ValidationError('Commission case approval changed; reload and try again');

    const existing = await sql.get('SELECT id FROM commission_receipts WHERE case_id=? AND payment_reference=?', [caseId,reference]);
    if (existing) throw new ValidationError('This payment reference is already recorded for this case', 'paymentReference');
    if (lockedCase.expected_commission_rwf != null) {
      const receivedBefore = await sql.get<{total:number}>('SELECT COALESCE(SUM(amount_rwf),0) AS total FROM commission_receipts WHERE case_id=?', [caseId]);
      const outstanding = Math.max(0, Number(lockedCase.expected_commission_rwf) - Number(receivedBefore?.total || 0));
      if (amount > outstanding) throw new ValidationError(`Receipt exceeds the outstanding expected commission of ${outstanding} RWF`, 'amountRwf');
    }
    receiptId = await sql.insert(`INSERT INTO commission_receipts (public_id,case_id,amount_rwf,received_at,payment_reference,received_from,evidence_note,recorded_by)
      VALUES (?,?,?,?,?,?,?,?)`, [newPublicId('rcp'),caseId,amount,receivedAt,reference,optionalText(body.receivedFrom,'receivedFrom',200),optionalText(body.evidenceNote,'evidenceNote',2000),actor]);
    const partnerAmount = lockedCase.dealer_id ? Math.floor(amount * Number(lockedCase.partner_share_pct) / 100) : 0;
    const net = amount - partnerAmount;
    // Referrer compensation is NEVER inferred or defaulted. Only owner-approved
    // terms are effective. Percentage terms accrue per receipt; fixed-total terms
    // are paid once the expected commission has been fully received.
    const receivedAfterThis = await sql.get<{total:number}>('SELECT COALESCE(SUM(amount_rwf),0) AS total FROM commission_receipts WHERE case_id=?', [caseId]);
    const fullyReceived = lockedCase.expected_commission_rwf != null && Number(receivedAfterThis?.total) >= Number(lockedCase.expected_commission_rwf);
    let referrerAmount = 0;
    if (lockedCase.owner_approved_at && lockedCase.referrer_name && lockedCase.referrer_compensation_type === 'percentage_of_net') {
      referrerAmount = Math.floor(net * Number(lockedCase.referrer_share_pct || 0) / 100);
    } else if (lockedCase.owner_approved_at && lockedCase.referrer_name && lockedCase.referrer_compensation_type === 'fixed_total' && fullyReceived) {
      const alreadyPaidOrPending = await sql.get<{total:number}>("SELECT COALESCE(SUM(amount_rwf),0) AS total FROM commission_payouts WHERE case_id=? AND payout_type='referrer_reward'", [caseId]);
      referrerAmount = Math.max(0, Number(lockedCase.referrer_fixed_rwf || 0) - Number(alreadyPaidOrPending?.total || 0));
    }
    if (partnerAmount > 0 && lockedCase.dealer_id) {
      const dealer = await sql.get<any>('SELECT name,phone FROM dealers WHERE id=?', [lockedCase.dealer_id]);
      await sql.insert(`INSERT INTO commission_payouts (public_id,case_id,receipt_id,payout_type,recipient_name,recipient_phone,amount_rwf)
        VALUES (?,?,?,?,?,?,?)`, [newPublicId('pay'),caseId,receiptId,'showroom_partner',dealer?.name || 'Showroom partner',dealer?.phone || null,partnerAmount]);
    }
    if (referrerAmount > 0) {
      await sql.insert(`INSERT INTO commission_payouts (public_id,case_id,receipt_id,payout_type,recipient_name,recipient_phone,amount_rwf)
        VALUES (?,?,?,?,?,?,?)`, [newPublicId('pay'),caseId,receiptId,'referrer_reward',lockedCase.referrer_name,lockedCase.referrer_phone,referrerAmount]);
    }
    const total = await sql.get<{total:number}>('SELECT COALESCE(SUM(amount_rwf),0) AS total FROM commission_receipts WHERE case_id=?', [caseId]);
    const nextStatus = lockedCase.expected_commission_rwf != null && Number(total?.total) >= Number(lockedCase.expected_commission_rwf) ? 'received' : 'partially_received';
    await sql.run(`UPDATE commission_cases SET status=?, updated_at=${sql.nowExpr} WHERE id=?`, [nextStatus,caseId]);
  });
  await activity.log({ subjectType: 'commission_case', subjectId: caseId, actor, action: 'commission_receipt_recorded', detail: { receiptId, amountRwf: amount, paymentReference: reference } });
  res.status(201).json({ receipt: await sql.get('SELECT * FROM commission_receipts WHERE id=?', [receiptId]), payouts: await sql.all('SELECT * FROM commission_payouts WHERE receipt_id=?', [receiptId]) });
}));

financeRouter.get('/payouts', requireAdmin, handle(async (req, res) => {
  const status = optionalText(req.query.status, 'status', 30);
  const rows = await sql.all(`SELECT p.*, c.name AS customer_name, cc.public_id AS case_public_id FROM commission_payouts p
    JOIN commission_cases cc ON cc.id=p.case_id JOIN customers c ON c.id=cc.customer_id
    WHERE 1=1 ${status ? 'AND p.status=?' : ''} ORDER BY p.created_at DESC`, status ? [status] : []);
  res.json({ payouts: rows });
}));

financeRouter.patch('/payouts/:id', requireAdmin, handle(async (req, res) => {
  const payoutId = positiveId(req.params.id, 'id');
  const body = bodyOf(req.body); rejectUnknownFields(body, ['action','paymentReference','notes']);
  const action = requireText(body.action, 'action', 20);
  const current = await sql.get<any>('SELECT * FROM commission_payouts WHERE id=?', [payoutId]);
  if (!current) return void res.status(404).json({ error: 'Payout not found' });
  if (action === 'approve') {
    if (current.status !== 'pending') throw new ValidationError('Only pending payouts can be approved');
    await sql.run(`UPDATE commission_payouts SET status='approved', approved_by='admin', notes=COALESCE(?,notes), updated_at=${sql.nowExpr} WHERE id=?`, [optionalText(body.notes,'notes',1000),payoutId]);
  } else if (action === 'mark_paid') {
    if (current.status !== 'approved') throw new ValidationError('Only approved payouts can be marked paid');
    const ref = requireText(body.paymentReference, 'paymentReference', 120);
    await sql.run(`UPDATE commission_payouts SET status='paid', paid_at=${sql.nowExpr}, payment_reference=?, notes=COALESCE(?,notes), updated_at=${sql.nowExpr} WHERE id=?`, [ref,optionalText(body.notes,'notes',1000),payoutId]);
  } else throw new ValidationError('action must be approve or mark_paid', 'action');
  await activity.log({ subjectType: 'commission_payout', subjectId: payoutId, actor: 'admin', action: `commission_payout_${action}`, fromState: current.status, toState: action === 'approve' ? 'approved' : 'paid' });
  res.json({ payout: await sql.get('SELECT * FROM commission_payouts WHERE id=?', [payoutId]) });
}));
