import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireAdmin } from '../middleware/require-admin';
import { sql } from '../db/connection';
import { activity } from '../db/activity';
import { bodyOf, optionalEnum, optionalInt, optionalMoney, optionalText, requireText, rejectUnknownFields, ValidationError } from '../services/crm-validation';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { OFFER_UPLOAD_DIR } from '../lib/paths';
import { downloadPrivateObject, parsePrivateRef, storageConfigured } from '../lib/storage';
import {
  contracts, contractVersions, contractInstallments, contractPayments, contractAllocations,
  contractReversals, contractDocuments, contractApprovals, contractTransfers, contractCommissionLinks,
  recomputeContractStatus, flagReversalAfterTransfer, effectivePaymentAmount, sumActiveAllocations,
} from '../db/contracts';
import { CUSTOMER_SETTABLE_STATUSES } from '../services/customer-types';
import type { ContractStatus, PaymentStatus } from '../services/contract-types';
import { newPublicId } from '../services/crm-identity';

export const contractsRouter = Router();
const ACTOR = 'admin';

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try { await fn(req, res); }
    catch (err) {
      if (err instanceof ValidationError) { res.status(400).json({ error: err.message, field: err.field }); return; }
      next(err);
    }
  };
}
function positiveId(v: unknown, field = 'id'): number {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw new ValidationError(`${field} must be a positive integer`, field);
  return n;
}
function isOwner(req: Request): boolean { return Boolean((req as any).session?.isAdmin); }
function actorOf(req: Request): string {
  const s = (req as any).session || {};
  return s.isAdmin ? 'admin' : `employee:${s.employeeId}`;
}

// ---------- list / create ----------
contractsRouter.get('/', requireAdmin, handle(async (req, res) => {
  const customerId = req.query.customerId ? positiveId(req.query.customerId, 'customerId') : undefined;
  const vehicleId = req.query.physicalVehicleId ? positiveId(req.query.physicalVehicleId, 'physicalVehicleId') : undefined;
  const status = optionalText(req.query.status, 'status', 40) ?? undefined;
  const includeArchived = req.query.includeArchived === 'true';
  const list = await contracts.list({ customerId, vehicleId, status, includeArchived });
  res.json({ contracts: list });
}));

contractsRouter.post('/', requireAdmin, handle(async (req, res) => {
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['customerId','physicalVehicleId','dealerId','loanApplicationId','agreedPriceRwf','depositRwf','termMonths','startDate','endDate','languagePrimary','currency','termsJson']);
  const customerId = positiveId(body.customerId, 'customerId');
  const cust = await sql.get<any>('SELECT id FROM customers WHERE id = ? AND archived_at IS NULL', [customerId]);
  if (!cust) return void res.status(404).json({ error: 'Customer not found' });
  const agreed = positiveId(body.agreedPriceRwf, 'agreedPriceRwf');
  const deposit = body.depositRwf == null ? 0 : Number(body.depositRwf);
  if (!Number.isSafeInteger(deposit) || deposit < 0) throw new ValidationError('depositRwf must be a non-negative integer', 'depositRwf');
  if (deposit > agreed) throw new ValidationError('deposit cannot exceed agreed price', 'depositRwf');
  const termMonths = body.termMonths == null || body.termMonths === '' ? null : positiveId(body.termMonths, 'termMonths');
  const physicalVehicleId = body.physicalVehicleId == null || body.physicalVehicleId === '' ? null : positiveId(body.physicalVehicleId, 'physicalVehicleId');
  const dealerId = body.dealerId == null || body.dealerId === '' ? null : positiveId(body.dealerId, 'dealerId');
  const loanApplicationId = body.loanApplicationId == null || body.loanApplicationId === '' ? null : positiveId(body.loanApplicationId, 'loanApplicationId');
  if (loanApplicationId) {
    const loan = await sql.get<any>('SELECT id, customer_id, archived_at FROM loan_applications WHERE id = ?', [loanApplicationId]);
    if (!loan || loan.archived_at) return void res.status(404).json({ error: 'Loan application not found' });
    if (loan.customer_id !== customerId) return void res.status(400).json({ error: 'Loan does not belong to this customer' });
  }
  const actor = actorOf(req);
  const c = await contracts.create({
    customerId, physicalVehicleId, dealerId, loanApplicationId, agreedPriceRwf: agreed, depositRwf: deposit,
    termMonths, startDate: optionalText(body.startDate, 'startDate', 40), endDate: optionalText(body.endDate, 'endDate', 40),
    languagePrimary: optionalText(body.languagePrimary, 'languagePrimary', 10) ?? 'en',
    currency: optionalText(body.currency, 'currency', 3) ?? 'RWF',
    createdBy: actor, termsJson: optionalText(body.termsJson, 'termsJson', 100000) ?? '{}',
  }, actor);
  res.status(201).json({ contract: c });
}));

// ---------- detail ----------
contractsRouter.get('/:id', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  const c = await contracts.get(id);
  if (!c) return void res.status(404).json({ error: 'Contract not found' });
  const [versions, installments, payments, allocations, documents, approvals, transfers, links] = await Promise.all([
    contractVersions.list(id), contractInstallments.list(id), contractPayments.list(id),
    contractAllocations.listByContract(id), contractDocuments.list(id), contractApprovals.list(id),
    contractTransfers.list(id), contractCommissionLinks.list(id),
  ]);
  const session = (req as any).session || {};
  const isAdmin = Boolean(session.isAdmin);
  // redact sensitive registered-owner identity for non-admin
  const safeTransfers = isAdmin ? transfers : transfers.map(t => ({
    ...t,
    registeredOwnerIdNumber: null, registeredOwnerPhone: null, registeredOwnerAddress: null,
    authorizationStorageKey: null, undertakingStorageKey: null, evidenceStorageKeys: null,
  }));
  res.json({ contract: c, versions, installments, payments, allocations, documents, approvals, transfers: safeTransfers, commissionLinks: links });
}));

// ---------- update ----------
contractsRouter.put('/:id', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  const c = await contracts.get(id);
  if (!c) return void res.status(404).json({ error: 'Contract not found' });
  if (['cancelled', 'archived', 'ownership_transferred'].includes(c.status)) return void res.status(409).json({ error: 'Contract cannot be edited in this state' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['physicalVehicleId','dealerId','loanApplicationId','languagePrimary','startDate','endDate','ownerReviewRequired','ownerReviewReason']);
  const updated = await contracts.update(id, {
    physicalVehicleId: body.physicalVehicleId === undefined ? undefined : (body.physicalVehicleId === null || body.physicalVehicleId === '' ? null : positiveId(body.physicalVehicleId, 'physicalVehicleId')),
    dealerId: body.dealerId === undefined ? undefined : (body.dealerId === null || body.dealerId === '' ? null : positiveId(body.dealerId, 'dealerId')),
    loanApplicationId: body.loanApplicationId === undefined ? undefined : (body.loanApplicationId === null || body.loanApplicationId === '' ? null : positiveId(body.loanApplicationId, 'loanApplicationId')),
    languagePrimary: body.languagePrimary === undefined ? undefined : optionalText(body.languagePrimary, 'languagePrimary', 10) ?? undefined,
    startDate: body.startDate === undefined ? undefined : optionalText(body.startDate, 'startDate', 40),
    endDate: body.endDate === undefined ? undefined : optionalText(body.endDate, 'endDate', 40),
    ownerReviewRequired: body.ownerReviewRequired === undefined ? undefined : Boolean(body.ownerReviewRequired),
    ownerReviewReason: body.ownerReviewReason === undefined ? undefined : optionalText(body.ownerReviewReason, 'ownerReviewReason', 1000),
  }, actorOf(req));
  res.json({ contract: updated });
}));

// ---------- status transitions ----------
contractsRouter.post('/:id/submit', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  const c = await contracts.get(id);
  if (!c) return void res.status(404).json({ error: 'Contract not found' });
  if (c.status !== 'draft') return void res.status(409).json({ error: 'Only draft contracts can be submitted' });
  const updated = await contracts.setStatus(id, 'pending_approval', actorOf(req), optionalText(bodyOf(req.body).note, 'note', 1000));
  await contractApprovals.log(id, c.approvedVersionId, 'contract_submitted_for_approval', actorOf(req), optionalText(bodyOf(req.body).note, 'note', 1000), null);
  res.json({ contract: updated });
}));

contractsRouter.post('/:id/approve', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can approve a contract' });
  const id = positiveId(req.params.id, 'id');
  const c = await contracts.get(id);
  if (!c) return void res.status(404).json({ error: 'Contract not found' });
  if (c.status !== 'pending_approval') return void res.status(409).json({ error: 'Contract is not pending approval' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['versionId', 'note']);
  const versionId = body.versionId == null ? c.currentVersionId : positiveId(body.versionId, 'versionId');
  if (!versionId) return void res.status(400).json({ error: 'A contract version is required' });
  const v = await contractVersions.get(versionId);
  if (!v || v.contractId !== id) return void res.status(400).json({ error: 'Version does not belong to this contract' });
  await contractVersions.approve(versionId, 'owner');
  const updated = await contracts.setStatus(id, 'approved', 'owner', optionalText(body.note, 'note', 1000));
  await sql.run(`UPDATE contracts SET approved_version_id = ?, approved_by = 'owner', approved_at = ${sql.nowExpr}, updated_at = ${sql.nowExpr} WHERE id = ?`, [versionId, id]);
  await contractApprovals.log(id, versionId, 'contract_approved', 'owner', optionalText(body.note, 'note', 1000), { versionId });
  res.json({ contract: await contracts.get(id) });
}));

contractsRouter.post('/:id/reject', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can reject a contract' });
  const id = positiveId(req.params.id, 'id');
  const c = await contracts.get(id);
  if (!c) return void res.status(404).json({ error: 'Contract not found' });
  if (c.status !== 'pending_approval') return void res.status(409).json({ error: 'Contract is not pending approval' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['note']);
  const updated = await contracts.setStatus(id, 'draft', 'owner', optionalText(body.note, 'note', 1000));
  await contractApprovals.log(id, c.approvedVersionId, 'contract_rejected', 'owner', optionalText(body.note, 'note', 1000), null);
  res.json({ contract: updated });
}));

contractsRouter.post('/:id/activate', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can activate a contract' });
  const id = positiveId(req.params.id, 'id');
  const c = await contracts.get(id);
  if (!c) return void res.status(404).json({ error: 'Contract not found' });
  if (c.status !== 'signed') return void res.status(409).json({ error: 'Contract must be signed before activation' });
  const updated = await contracts.setStatus(id, 'active', 'owner', optionalText(bodyOf(req.body).note, 'note', 1000));
  await contractApprovals.log(id, c.approvedVersionId, 'contract_activated', 'owner', optionalText(bodyOf(req.body).note, 'note', 1000), null);
  res.json({ contract: updated });
}));

contractsRouter.post('/:id/cancel', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can cancel a contract' });
  const id = positiveId(req.params.id, 'id');
  const c = await contracts.get(id);
  if (!c) return void res.status(404).json({ error: 'Contract not found' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['note']);
  const updated = await contracts.setStatus(id, 'cancelled', 'owner', optionalText(body.note, 'note', 1000));
  await contractApprovals.log(id, c.approvedVersionId, 'contract_cancelled', 'owner', optionalText(body.note, 'note', 1000), null);
  res.json({ contract: updated });
}));

contractsRouter.post('/:id/archive', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can archive a contract' });
  const id = positiveId(req.params.id, 'id');
  const c = await contracts.get(id);
  if (!c) return void res.status(404).json({ error: 'Contract not found' });
  const body = bodyOf(req.body ?? {});
  rejectUnknownFields(body, ['reason']);
  const updated = await contracts.archive(id, optionalText(body.reason, 'reason', 1000), actorOf(req));
  res.json({ contract: updated });
}));

// ---------- versions ----------
contractsRouter.get('/:id/versions', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  res.json({ versions: await contractVersions.list(id) });
}));
contractsRouter.post('/:id/versions', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  const c = await contracts.get(id);
  if (!c) return void res.status(404).json({ error: 'Contract not found' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['termsJson','customRulesJson']);
  const v = await contractVersions.create(id, {
    termsJson: optionalText(body.termsJson, 'termsJson', 100000) ?? '{}',
    customRulesJson: optionalText(body.customRulesJson, 'customRulesJson', 100000),
    createdBy: actorOf(req),
  }, actorOf(req));
  await sql.run(`UPDATE contracts SET current_version_id = ?, updated_at = ${sql.nowExpr} WHERE id = ?`, [v.id, id]);
  res.status(201).json({ version: v });
}));
contractsRouter.post('/versions/:vid/approve', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can approve a version' });
  const vid = positiveId(req.params.vid, 'vid');
  const v = await contractVersions.get(vid);
  if (!v) return void res.status(404).json({ error: 'Version not found' });
  const approved = await contractVersions.approve(vid, 'owner');
  // supersede previous approved version
  const c = await contracts.get(v.contractId);
  if (c?.approvedVersionId && c.approvedVersionId !== vid) {
    await contractVersions.supersede(c.approvedVersionId, vid, 'owner');
  }
  await contractApprovals.log(v.contractId, vid, 'contract_version_approved', 'owner', optionalText(bodyOf(req.body).note, 'note', 1000), { versionNumber: v.versionNumber });
  res.json({ version: approved });
}));

// ---------- installments ----------
contractsRouter.get('/:id/installments', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  res.json({ installments: await contractInstallments.list(id) });
}));
contractsRouter.post('/installments/:iid/waive', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can waive an installment' });
  const iid = positiveId(req.params.iid, 'iid');
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['reason']);
  const reason = requireText(body.reason, 'reason', 500);
  const inst = await contractInstallments.waive(iid, reason, 'owner');
  if (!inst) return void res.status(404).json({ error: 'Installment not found' });
  await contractApprovals.log(inst.contractId, null, 'contract_installment_waived', 'owner', reason, { installmentId: iid });
  await recomputeContractStatus(inst.contractId, 'owner');
  res.json({ installment: inst });
}));

// ---------- payments ----------
contractsRouter.get('/:id/payments', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  res.json({ payments: await contractPayments.list(id) });
}));
contractsRouter.post('/:id/payments', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  const c = await contracts.get(id);
  if (!c) return void res.status(404).json({ error: 'Contract not found' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['amountRwf','receivedAt','paymentReference','receivedFrom','paymentMethod','evidenceNote']);
  const amount = positiveId(body.amountRwf, 'amountRwf');
  const receivedAt = requireText(body.receivedAt, 'receivedAt', 40);
  if (Number.isNaN(Date.parse(receivedAt))) throw new ValidationError('receivedAt must be a valid date', 'receivedAt');
  const reference = requireText(body.paymentReference, 'paymentReference', 120);
  const existing = await sql.get<any>('SELECT id FROM contract_payments WHERE contract_id = ? AND payment_reference = ?', [id, reference]);
  if (existing) throw new ValidationError('This payment reference is already recorded for this contract', 'paymentReference');
  const actor = actorOf(req);
  const p = await contractPayments.create({
    contractId: id, amountRwf: amount, receivedAt, paymentReference: reference,
    receivedFrom: optionalText(body.receivedFrom, 'receivedFrom', 200),
    paymentMethod: optionalText(body.paymentMethod, 'paymentMethod', 40),
    evidenceNote: optionalText(body.evidenceNote, 'evidenceNote', 2000),
    recordedBy: actor,
  });
  await recomputeContractStatus(id, actor);
  res.status(201).json({ payment: p });
}));
contractsRouter.post('/payments/:pid/reverse', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can reverse a payment' });
  const pid = positiveId(req.params.pid, 'pid');
  const p = await contractPayments.get(pid);
  if (!p) return void res.status(404).json({ error: 'Payment not found' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['reversalType','amountRwf','reason','evidenceNote','allocationIds']);
  const reversalType = requireText(body.reversalType, 'reversalType', 20) as 'full' | 'partial';
  if (reversalType !== 'full' && reversalType !== 'partial') throw new ValidationError('reversalType must be full or partial', 'reversalType');
  const reason = requireText(body.reason, 'reason', 1000);
  const amount = body.amountRwf == null ? p.amountRwf : positiveId(body.amountRwf, 'amountRwf');
  const effective = await effectivePaymentAmount(pid);
  if (amount > effective) throw new ValidationError(`Reversal amount exceeds effective payment amount of ${effective}`, 'amountRwf');
  const actor = 'owner';
  let reversal;
  await sql.tx(async () => {
    const lockClause = sql.engine === 'postgres' ? ' FOR UPDATE' : '';
    await sql.get(`SELECT id FROM contract_payments WHERE id = ?${lockClause}`, [pid]);
    reversal = await contractReversals.create({
      contractId: p.contractId, paymentId: pid, reversalType, amountRwf: amount, reason, reversedBy: actor,
      evidenceNote: optionalText(body.evidenceNote, 'evidenceNote', 2000),
    });
    // allocation adjustments
    const allocIds = Array.isArray(body.allocationIds) ? body.allocationIds.map((x: any) => Number(x)) : [];
    let remainingToReverse = amount;
    const allocs = await contractAllocations.listByPayment(pid);
    const activeAllocs = allocs.filter(a => a.status === 'active');
    if (allocIds.length) {
      for (const aid of allocIds) {
        const a = activeAllocs.find(x => x.id === aid);
        if (!a) continue;
        const revAmt = Math.min(a.allocatedAmountRwf, remainingToReverse);
        if (revAmt <= 0) continue;
        if (revAmt === a.allocatedAmountRwf) {
          await contractAllocations.reverse(a.id, reason, actor);
        } else {
          // partial: reverse original, create remainder allocation
          await contractAllocations.reverse(a.id, reason, actor);
          await contractAllocations.allocate({ contractId: p.contractId, paymentId: pid, installmentId: a.installmentId, amountRwf: a.allocatedAmountRwf - revAmt, allocatedBy: actor });
        }
        remainingToReverse -= revAmt;
      }
    } else {
      // auto: reverse allocations in reverse order
      for (const a of [...activeAllocs].reverse()) {
        if (remainingToReverse <= 0) break;
        const revAmt = Math.min(a.allocatedAmountRwf, remainingToReverse);
        if (revAmt === a.allocatedAmountRwf) {
          await contractAllocations.reverse(a.id, reason, actor);
        } else {
          await contractAllocations.reverse(a.id, reason, actor);
          await contractAllocations.allocate({ contractId: p.contractId, paymentId: pid, installmentId: a.installmentId, amountRwf: a.allocatedAmountRwf - revAmt, allocatedBy: actor });
        }
        remainingToReverse -= revAmt;
      }
    }
    // update payment status
    const newEffective = await effectivePaymentAmount(pid);
    const activeAllocated = await sumActiveAllocationsForPayment(pid);
    let newStatus: PaymentStatus = 'recorded';
    if (newEffective <= 0) newStatus = 'reversed';
    else if (activeAllocated >= newEffective) newStatus = 'allocated';
    else if (activeAllocated > 0) newStatus = 'partially_allocated';
    else newStatus = 'recorded';
    await contractPayments.updateStatus(pid, newStatus);
    if (reversal) await contractReversals.markApplied((reversal as any).id);
    // flag owner review if completed transfer exists
    await flagReversalAfterTransfer(p.contractId, reason, actor);
  });
  await activity.log({ subjectType: 'contract_payment', subjectId: pid, actor, action: 'contract_payment_reversed', detail: { reversalId: (reversal as any)?.id, amount, reason } });
  await contractApprovals.log(p.contractId, null, 'contract_payment_reversed', actor, reason, { paymentId: pid, amount });
  await recomputeContractStatus(p.contractId, actor);
  res.json({ payment: await contractPayments.get(pid), reversal });
}));

async function sumActiveAllocationsForPayment(paymentId: number): Promise<number> {
  const row = await sql.get<{ n: number }>("SELECT COALESCE(SUM(allocated_amount_rwf),0) AS n FROM contract_payment_allocations WHERE payment_id = ? AND status = 'active'", [paymentId]);
  return Number(row?.n || 0);
}

// ---------- allocations ----------
contractsRouter.post('/:id/allocations', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  const c = await contracts.get(id);
  if (!c) return void res.status(404).json({ error: 'Contract not found' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['paymentId','installmentId','amountRwf']);
  const paymentId = positiveId(body.paymentId, 'paymentId');
  const installmentId = positiveId(body.installmentId, 'installmentId');
  const amount = positiveId(body.amountRwf, 'amountRwf');
  const payment = await contractPayments.get(paymentId);
  if (!payment || payment.contractId !== id) return void res.status(404).json({ error: 'Payment not found' });
  const inst = (await contractInstallments.list(id)).find(i => i.id === installmentId);
  if (!inst) return void res.status(404).json({ error: 'Installment not found' });
  const actor = actorOf(req);
  let result;
  await sql.tx(async () => {
    const lockClause = sql.engine === 'postgres' ? ' FOR UPDATE' : '';
    await sql.get(`SELECT id FROM contract_payments WHERE id = ?${lockClause}`, [paymentId]);
    await sql.get(`SELECT id FROM contract_installments WHERE id = ?${lockClause}`, [installmentId]);
    const unallocatedPayment = payment.amountRwf - (await contractAllocations.activeAllocatedForPayment(paymentId)) - (await (async () => {
      const revs = await contractReversals.listByPayment(paymentId);
      return revs.reduce((s, r) => s + r.amountRwf, 0);
    })());
    // effective unallocated = effective payment - active allocated
    const effUnalloc = (await effectivePaymentAmount(paymentId)) - (await contractAllocations.activeAllocatedForPayment(paymentId));
    if (amount > effUnalloc) throw new ValidationError(`Allocation exceeds unallocated payment amount of ${effUnalloc}`, 'amountRwf');
    const instPaid = await sumActiveAllocations(installmentId);
    const instRemaining = inst.amountRwf - instPaid;
    if (amount > instRemaining) throw new ValidationError(`Allocation exceeds installment remaining balance of ${instRemaining}`, 'amountRwf');
    // unique pair check
    const existing = await sql.get<any>('SELECT id FROM contract_payment_allocations WHERE payment_id = ? AND installment_id = ?', [paymentId, installmentId]);
    if (existing) throw new ValidationError('An allocation already exists for this payment/installment pair; reverse it first', 'installmentId');
    result = await contractAllocations.allocate({ contractId: id, paymentId, installmentId, amountRwf: amount, allocatedBy: actor });
  });
  // update payment status
  const activeAllocated = await contractAllocations.activeAllocatedForPayment(paymentId);
  const eff = await effectivePaymentAmount(paymentId);
  let newStatus: PaymentStatus = 'recorded';
  if (eff <= 0) newStatus = 'reversed';
  else if (activeAllocated >= eff) newStatus = 'allocated';
  else if (activeAllocated > 0) newStatus = 'partially_allocated';
  await contractPayments.updateStatus(paymentId, newStatus);
  await recomputeContractStatus(id, actor);
  res.status(201).json({ allocation: result });
}));
contractsRouter.post('/allocations/:aid/reverse', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can reverse an allocation' });
  const aid = positiveId(req.params.aid, 'aid');
  const a = await contractAllocations.get(aid);
  if (!a) return void res.status(404).json({ error: 'Allocation not found' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['reason']);
  const reason = requireText(body.reason, 'reason', 500);
  const actor = 'owner';
  await sql.tx(async () => {
    const lockClause = sql.engine === 'postgres' ? ' FOR UPDATE' : '';
    await sql.get(`SELECT id FROM contract_payment_allocations WHERE id = ?${lockClause}`, [aid]);
    await contractAllocations.reverse(aid, reason, actor);
  });
  // recompute payment status
  const activeAllocated = await contractAllocations.activeAllocatedForPayment(a.paymentId);
  const eff = await effectivePaymentAmount(a.paymentId);
  let newStatus: PaymentStatus = 'recorded';
  if (eff <= 0) newStatus = 'reversed';
  else if (activeAllocated >= eff) newStatus = 'allocated';
  else if (activeAllocated > 0) newStatus = 'partially_allocated';
  await contractPayments.updateStatus(a.paymentId, newStatus);
  await recomputeContractStatus(a.contractId, actor);
  res.json({ allocation: await contractAllocations.get(aid) });
}));

// ---------- documents ----------
contractsRouter.get('/:id/documents', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  res.json({ documents: await contractDocuments.list(id) });
}));
contractsRouter.post('/:id/documents', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  const c = await contracts.get(id);
  if (!c) return void res.status(404).json({ error: 'Contract not found' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['contractVersionId','language','documentType','storageKey','contentHash']);
  const versionId = body.contractVersionId == null ? (c.approvedVersionId ?? c.currentVersionId) : positiveId(body.contractVersionId, 'contractVersionId');
  if (!versionId) return void res.status(400).json({ error: 'A contract version is required' });
  const v = await contractVersions.get(versionId);
  if (!v || v.contractId !== id) return void res.status(400).json({ error: 'Version does not belong to this contract' });
  const language = requireText(body.language, 'language', 5);
  if (language !== 'en' && language !== 'rw') throw new ValidationError('language must be en or rw', 'language');
  const storageKey = requireText(body.storageKey, 'storageKey', 500);
  const contentHash = requireText(body.contentHash, 'contentHash', 200);
  const doc = await contractDocuments.add({
    contractId: id, contractVersionId: versionId, language, documentType: optionalText(body.documentType, 'documentType', 40) ?? 'contract',
    storageKey, contentHash, createdBy: actorOf(req),
  });
  res.status(201).json({ document: doc });
}));
contractsRouter.post('/documents/:did/issue', requireAdmin, handle(async (req, res) => {
  const did = positiveId(req.params.did, 'did');
  const d = await contractDocuments.issue(did, actorOf(req));
  if (!d) return void res.status(404).json({ error: 'Document not found' });
  res.json({ document: d });
}));
contractsRouter.post('/documents/:did/sign', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can sign a document' });
  const did = positiveId(req.params.did, 'did');
  const d = await contractDocuments.get(did);
  if (!d) return void res.status(404).json({ error: 'Document not found' });
  if (d.status === 'signed') return void res.status(409).json({ error: 'Document already signed' });
  if (d.status !== 'issued') return void res.status(409).json({ error: 'Document must be issued before signing' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['signedBy']);
  const signedBy = requireText(body.signedBy ?? 'owner', 'signedBy', 200);
  const signed = await contractDocuments.sign(did, signedBy, 'owner');
  await contractApprovals.log(d.contractId, d.contractVersionId, d.language === 'en' ? 'contract_signed_en' : 'contract_signed_rw', 'owner', null, { documentId: did });
  // check if both languages signed for approved version -> contract can become signed
  const docs = await contractDocuments.list(d.contractId);
  const approvedVersionId = (await contracts.get(d.contractId))?.approvedVersionId ?? null;
  const enSigned = docs.some(x => x.language === 'en' && x.status === 'signed' && x.contractVersionId === approvedVersionId);
  const rwSigned = docs.some(x => x.language === 'rw' && x.status === 'signed' && x.contractVersionId === approvedVersionId);
  if (enSigned && rwSigned) {
    const c = await contracts.get(d.contractId);
    if (c && c.status === 'approved') {
      await contracts.setStatus(d.contractId, 'signed', 'owner', 'both language copies signed');
      await contractApprovals.log(d.contractId, approvedVersionId, 'contract_signed', 'owner', null, { en: true, rw: true });
    }
  }
  res.json({ document: signed });
}));
contractsRouter.post('/documents/:did/archive', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can archive a document' });
  const did = positiveId(req.params.did, 'did');
  const d = await contractDocuments.get(did);
  if (!d) return void res.status(404).json({ error: 'Document not found' });
  if (d.status === 'signed') return void res.status(409).json({ error: 'Signed documents cannot be archived' });
  const archived = await contractDocuments.archive(did, 'owner');
  res.json({ document: archived });
}));

// ---------- approval history ----------
contractsRouter.get('/:id/approval-history', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  res.json({ history: await contractApprovals.list(id) });
}));

// ---------- transfers ----------
contractsRouter.get('/:id/transfers', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  res.json({ transfers: await contractTransfers.list(id) });
}));
contractsRouter.post('/:id/transfers', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  const c = await contracts.get(id);
  if (!c) return void res.status(404).json({ error: 'Contract not found' });
  if (!c.physicalVehicleId) return void res.status(400).json({ error: 'Contract must have a physical vehicle before transfer' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['registeredOwnerType','registeredOwnerName','registeredOwnerIdType','registeredOwnerIdNumber','registeredOwnerPhone','registeredOwnerAddress','intendedNewOwnerCustomerId','intendedNewOwnerName','authorizationStorageKey','undertakingStorageKey','evidenceStorageKeys','responsiblePerson']);
  const registeredOwnerType = requireText(body.registeredOwnerType, 'registeredOwnerType', 20);
  if (registeredOwnerType !== 'individual' && registeredOwnerType !== 'company') throw new ValidationError('registeredOwnerType must be individual or company', 'registeredOwnerType');
  const registeredOwnerName = requireText(body.registeredOwnerName, 'registeredOwnerName', 200);
  const actor = actorOf(req);
  const t = await contractTransfers.create({
    contractId: id, physicalVehicleId: c.physicalVehicleId, registeredOwnerType, registeredOwnerName,
    registeredOwnerIdType: optionalText(body.registeredOwnerIdType, 'registeredOwnerIdType', 40),
    registeredOwnerIdNumber: optionalText(body.registeredOwnerIdNumber, 'registeredOwnerIdNumber', 80),
    registeredOwnerPhone: optionalText(body.registeredOwnerPhone, 'registeredOwnerPhone', 40),
    registeredOwnerAddress: optionalText(body.registeredOwnerAddress, 'registeredOwnerAddress', 500),
    intendedNewOwnerCustomerId: body.intendedNewOwnerCustomerId == null || body.intendedNewOwnerCustomerId === '' ? null : positiveId(body.intendedNewOwnerCustomerId, 'intendedNewOwnerCustomerId'),
    intendedNewOwnerName: optionalText(body.intendedNewOwnerName, 'intendedNewOwnerName', 200),
    initiatedBy: actor,
    authorizationStorageKey: optionalText(body.authorizationStorageKey, 'authorizationStorageKey', 500),
    undertakingStorageKey: optionalText(body.undertakingStorageKey, 'undertakingStorageKey', 500),
    evidenceStorageKeys: optionalText(body.evidenceStorageKeys, 'evidenceStorageKeys', 5000),
    responsiblePerson: optionalText(body.responsiblePerson, 'responsiblePerson', 200),
  });
  await contractApprovals.log(id, c.approvedVersionId, 'contract_ownership_transfer_initiated', actor, null, { transferId: t.id });
  res.status(201).json({ transfer: t });
}));
contractsRouter.patch('/transfers/:tid/status', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can update transfer status' });
  const tid = positiveId(req.params.tid, 'tid');
  const t = await contractTransfers.get(tid);
  if (!t) return void res.status(404).json({ error: 'Transfer not found' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['status','note']);
  const status = requireText(body.status, 'status', 30);
  const allowed = ['pending','in_progress','verified','completed','rejected','cancelled'];
  if (!allowed.includes(status)) throw new ValidationError('Invalid transfer status', 'status');
  if (status === 'completed') {
    const c = await contracts.get(t.contractId);
    if (c?.status !== 'fully_paid') return void res.status(409).json({ error: 'Contract must be fully paid before ownership transfer completion' });
  }
  const updated = await contractTransfers.updateStatus(tid, status, 'owner', optionalText(body.note, 'note', 1000));
  res.json({ transfer: updated });
}));
contractsRouter.post('/transfers/:tid/cancel', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Only the owner can cancel a transfer' });
  const tid = positiveId(req.params.tid, 'tid');
  const t = await contractTransfers.get(tid);
  if (!t) return void res.status(404).json({ error: 'Transfer not found' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['reason']);
  const reason = requireText(body.reason, 'reason', 500);
  const cancelled = await contractTransfers.cancel(tid, reason, 'owner');
  res.json({ transfer: cancelled });
}));

// ---------- commission links ----------
contractsRouter.get('/:id/commission-links', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  res.json({ links: await contractCommissionLinks.list(id) });
}));
contractsRouter.post('/:id/commission-links', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  const c = await contracts.get(id);
  if (!c) return void res.status(404).json({ error: 'Contract not found' });
  const body = bodyOf(req.body);
  rejectUnknownFields(body, ['commissionCaseId','note']);
  const caseId = positiveId(body.commissionCaseId, 'commissionCaseId');
  const cc = await sql.get<any>('SELECT id FROM commission_cases WHERE id = ? AND archived_at IS NULL', [caseId]);
  if (!cc) return void res.status(404).json({ error: 'Commission case not found' });
  const link = await contractCommissionLinks.link(id, caseId, actorOf(req), optionalText(body.note, 'note', 1000));
  res.status(201).json({ link });
}));
contractsRouter.delete('/commission-links/:lid', requireAdmin, handle(async (req, res) => {
  const lid = positiveId(req.params.lid, 'lid');
  const ok = await contractCommissionLinks.unlink(lid, actorOf(req));
  if (!ok) return void res.status(404).json({ error: 'Link not found' });
  res.json({ removed: true });
}));

// ---------- demo (isolated) ----------
contractsRouter.post('/demo', requireAdmin, handle(async (req, res) => {
  const session = (req as any).session || {};
  if (!session.isAdmin) return void res.status(403).json({ error: 'Owner access required' });
  if (process.env.DEMO_MODE !== '1') return void res.status(403).json({ error: 'Demo mode is disabled. Set DEMO_MODE=1 in a local (SQLite) environment.' });
  if (sql.engine !== 'sqlite') return void res.status(403).json({ error: 'Demo creation is only allowed against the local SQLite database.' });
  const actor = 'admin';
  // demo customer
  const cust = await sql.get<any>("SELECT id FROM customers WHERE name = 'Jean Claude N.' AND archived_at IS NULL");
  let customerId: number;
  if (cust) customerId = Number(cust.id);
  else {
    customerId = await sql.insert("INSERT INTO customers (public_id, name, phone, source_type, source_review_status, status, name_key) VALUES (?,?,?,?,?,?,?)",
      ['cus_demo', 'Jean Claude N.', '+250700000099', 'personal_referral', 'approved', 'active', 'jean claude n']);
    await sql.run(`UPDATE customers SET source_review_status='approved', source_approved_by='owner', source_approved_at=${sql.nowExpr} WHERE id=?`, [customerId]);
  }
  // demo vehicle
  let vehicleId: number | null = null;
  const pv = await sql.get<any>("SELECT id FROM physical_vehicles WHERE internal_ref = 'DM-DEMO-000001'");
  if (pv) vehicleId = Number(pv.id);
  else {
    let modelId: number;
    const m = await sql.get<any>("SELECT id FROM vehicle_models WHERE make='BYD' AND model='Song Plus'");
    if (m) modelId = Number(m.id);
    else modelId = await sql.insert("INSERT INTO vehicle_models (public_id, make, model, make_key, model_key, dedupe_key, review_status) VALUES (?,?,?,?,?,?,?)",
      ['vm_demo', 'BYD', 'Song Plus', 'byd', 'song plus', 'byd|song plus|2024', 'DRAFT']);
    vehicleId = await sql.insert("INSERT INTO physical_vehicles (public_id, internal_ref, model_id, operational_status) VALUES (?,?,?,?)",
      ['pv_demo', 'DM-DEMO-000001', modelId, 'available']);
  }
  const c = await contracts.create({
    customerId, physicalVehicleId: vehicleId, agreedPriceRwf: 28000000, depositRwf: 8000000,
    termMonths: 20, startDate: new Date().toISOString().slice(0,10), languagePrimary: 'en',
    createdBy: actor, termsJson: JSON.stringify({ title: 'Derrick Motors Customer Installment-Sale Agreement (DEMO — NOT A REAL AGREEMENT)' }),
  }, actor);
  res.status(201).json({ contract: c, demo: true });
}));

// ---------- document hash verification ----------
contractsRouter.get('/documents/:did/verify', requireAdmin, handle(async (req, res) => {
  const did = positiveId(req.params.did, 'did');
  const d = await contractDocuments.get(did);
  if (!d) return void res.status(404).json({ error: 'Document not found' });
  const parsed = parsePrivateRef(d.storageKey);
  if (!parsed) return void res.status(400).json({ error: 'Storage key is not a private reference' });
  let bytes: Buffer | null = null;
  if (storageConfigured()) {
    const dl = await downloadPrivateObject(d.storageKey);
    if (dl) bytes = dl.data;
  } else {
    try { bytes = readFileSync(path.join(OFFER_UPLOAD_DIR, parsed.name)); } catch { bytes = null; }
  }
  if (!bytes) return void res.status(503).json({ error: 'Could not read stored document bytes' });
  const computed = createHash('sha256').update(bytes).digest('hex');
  res.json({ documentId: did, storedHash: d.contentHash, computedHash: computed, verified: computed === d.contentHash });
}));

// ---------- recompute ----------
contractsRouter.post('/:id/recompute', requireAdmin, handle(async (req, res) => {
  const id = positiveId(req.params.id, 'id');
  const c = await contracts.get(id);
  if (!c) return void res.status(404).json({ error: 'Contract not found' });
  const updated = await recomputeContractStatus(id, actorOf(req));
  res.json({ contract: updated });
}));

// ---------- sign check helper not needed ----------

export const CONTRACTS_ACTOR = ACTOR;
