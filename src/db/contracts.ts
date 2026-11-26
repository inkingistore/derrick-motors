import { sql } from './connection';
import { activity, DEFAULT_ACTOR } from './activity';
import { newPublicId } from '../services/crm-identity';
import { ValidationError } from '../services/crm-validation';
import type {
  Contract, ContractAllocation, ContractApprovalEvent, ContractCommissionLink,
  ContractDocument, ContractInstallment, ContractOwnershipTransfer, ContractPayment,
  ContractReversal, ContractStatus, ContractVersion, AllocationStatus, InstallmentType,
  PaymentStatus, ReversalStatus, ReversalType,
} from '../services/contract-types';

const NOW = sql.nowExpr;

function toNum(v: unknown): number | null { const n = Number(v); return Number.isFinite(n) ? n : null; }
function toReqNum(v: unknown): number { return Number(v) || 0; }
function toText(v: unknown): string | null { return v === null || v === undefined ? null : String(v); }
function toBool(v: unknown): boolean { return Number(v) === 1; }

// ---------- contracts ----------
function parseContract(row: any): Contract {
  return {
    id: toReqNum(row.id),
    publicId: String(row.public_id),
    customerId: toReqNum(row.customer_id),
    physicalVehicleId: row.physical_vehicle_id == null ? null : toReqNum(row.physical_vehicle_id),
    dealerId: row.dealer_id == null ? null : toReqNum(row.dealer_id),
    loanApplicationId: row.loan_application_id == null ? null : toReqNum(row.loan_application_id),
    contractReference: String(row.contract_reference),
    contractType: 'installment_sale',
    status: row.status as ContractStatus,
    languagePrimary: String(row.language_primary || 'en'),
    agreedPriceRwf: toReqNum(row.agreed_price_rwf),
    currency: String(row.currency || 'RWF'),
    depositRwf: toReqNum(row.deposit_rwf),
    termMonths: row.term_months == null ? null : toReqNum(row.term_months),
    startDate: toText(row.start_date),
    endDate: toText(row.end_date),
    currentVersionId: row.current_version_id == null ? null : toReqNum(row.current_version_id),
    approvedVersionId: row.approved_version_id == null ? null : toReqNum(row.approved_version_id),
    ownerReviewRequired: toBool(row.owner_review_required),
    ownerReviewReason: toText(row.owner_review_reason),
    ownerReviewRaisedAt: toText(row.owner_review_raised_at),
    createdBy: String(row.created_by),
    approvedBy: toText(row.approved_by),
    approvedAt: toText(row.approved_at),
    archivedAt: toText(row.archived_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export const contracts = {
  async nextReference(): Promise<string> {
    const year = new Date().getFullYear();
    let ref = '';
    await sql.tx(async () => {
      const lockClause = sql.engine === 'postgres' ? ' FOR UPDATE' : '';
      const row = await sql.get<{ next_value: number }>(`SELECT next_value FROM contract_sequences WHERE name='contract'${lockClause}`);
      if (!row) throw new Error('contract sequence not seeded');
      const seq = Number(row.next_value);
      await sql.run('UPDATE contract_sequences SET next_value = ? WHERE name = ?', [seq + 1, 'contract']);
      ref = `CTR-${year}-${String(seq).padStart(6, '0')}`;
    });
    return ref;
  },

  async create(input: {
    customerId: number; physicalVehicleId?: number | null; dealerId?: number | null;
    loanApplicationId?: number | null; agreedPriceRwf: number; depositRwf?: number;
    termMonths?: number | null; startDate?: string | null; endDate?: string | null;
    languagePrimary?: string; currency?: string; createdBy: string; termsJson?: string;
  }, actor = DEFAULT_ACTOR): Promise<Contract> {
    const ref = await this.nextReference();
    const deposit = input.depositRwf ?? 0;
    const id = await sql.insert(`INSERT INTO contracts
      (public_id, customer_id, physical_vehicle_id, dealer_id, loan_application_id,
       contract_reference, contract_type, status, language_primary, agreed_price_rwf,
       currency, deposit_rwf, term_months, start_date, end_date, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [newPublicId('ctr'), input.customerId, input.physicalVehicleId ?? null, input.dealerId ?? null,
       input.loanApplicationId ?? null, ref, 'installment_sale', 'draft',
       input.languagePrimary ?? 'en', input.agreedPriceRwf, input.currency ?? 'RWF',
       deposit, input.termMonths ?? null, input.startDate ?? null, input.endDate ?? null,
       input.createdBy]);
    // auto-create draft version 1
    const v = await contractVersions.create(id, {
      termsJson: input.termsJson ?? '{}', customRulesJson: null, createdBy: input.createdBy,
    }, actor);
    await sql.run('UPDATE contracts SET current_version_id = ?, updated_at = ' + NOW + ' WHERE id = ?', [v.id, id]);
    // generate installments
    await generateInstallments(id, input.agreedPriceRwf, deposit, input.termMonths ?? null, input.startDate ?? null);
    await activity.log({ subjectType: 'contract', subjectId: id, actor, action: 'contract_created', toState: 'draft', detail: { reference: ref, agreedPriceRwf: input.agreedPriceRwf } });
    await contractApprovals.log(id, null, 'contract_created', actor, null, { reference: ref });
    const created = await this.get(id);
    if (!created) throw new Error('contract not persisted');
    return created;
  },

  async get(id: number): Promise<Contract | null> {
    const row = await sql.get<any>('SELECT * FROM contracts WHERE id = ?', [id]);
    return row ? parseContract(row) : null;
  },
  async findByReference(ref: string): Promise<Contract | null> {
    const row = await sql.get<any>('SELECT * FROM contracts WHERE contract_reference = ?', [ref]);
    return row ? parseContract(row) : null;
  },
  async list(query: { customerId?: number; vehicleId?: number; status?: string; includeArchived?: boolean } = {}): Promise<Contract[]> {
    const where: string[] = [];
    const params: any[] = [];
    if (!query.includeArchived) where.push('archived_at IS NULL');
    if (query.customerId) { where.push('customer_id = ?'); params.push(query.customerId); }
    if (query.vehicleId) { where.push('physical_vehicle_id = ?'); params.push(query.vehicleId); }
    if (query.status) { where.push('status = ?'); params.push(query.status); }
    const rows = await sql.all<any>(`SELECT * FROM contracts ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC, id DESC`, params);
    return rows.map(parseContract);
  },
  async update(id: number, patch: {
    physicalVehicleId?: number | null; dealerId?: number | null; loanApplicationId?: number | null;
    languagePrimary?: string; startDate?: string | null; endDate?: string | null;
    ownerReviewRequired?: boolean; ownerReviewReason?: string | null;
  }, actor = DEFAULT_ACTOR): Promise<Contract | null> {
    const current = await this.get(id);
    if (!current) return null;
    const sets: string[] = [];
    const vals: any[] = [];
    if (patch.physicalVehicleId !== undefined) { sets.push('physical_vehicle_id = ?'); vals.push(patch.physicalVehicleId); }
    if (patch.dealerId !== undefined) { sets.push('dealer_id = ?'); vals.push(patch.dealerId); }
    if (patch.loanApplicationId !== undefined) { sets.push('loan_application_id = ?'); vals.push(patch.loanApplicationId); }
    if (patch.languagePrimary !== undefined) { sets.push('language_primary = ?'); vals.push(patch.languagePrimary); }
    if (patch.startDate !== undefined) { sets.push('start_date = ?'); vals.push(patch.startDate); }
    if (patch.endDate !== undefined) { sets.push('end_date = ?'); vals.push(patch.endDate); }
    if (patch.ownerReviewRequired !== undefined) { sets.push('owner_review_required = ?'); vals.push(patch.ownerReviewRequired ? 1 : 0); }
    if (patch.ownerReviewReason !== undefined) { sets.push('owner_review_reason = ?'); vals.push(patch.ownerReviewReason); }
    if (patch.ownerReviewReason !== undefined && patch.ownerReviewRequired) {
      sets.push('owner_review_raised_at = ' + NOW);
    }
    if (!sets.length) return current;
    sets.push('updated_at = ' + NOW);
    await sql.run(`UPDATE contracts SET ${sets.join(', ')} WHERE id = ?`, [...vals, id]);
    await activity.log({ subjectType: 'contract', subjectId: id, actor, action: 'contract_updated', detail: { patch } });
    return this.get(id);
  },
  async setStatus(id: number, newStatus: ContractStatus, actor = DEFAULT_ACTOR, note?: string | null): Promise<Contract | null> {
    const current = await this.get(id);
    if (!current) return null;
    // block manual fully_paid / ownership_transferred (computed/legal events)
    if (newStatus === 'fully_paid' || newStatus === 'ownership_transferred') {
      throw new ValidationError('This status is computed, not manually set', 'status');
    }
    const allowed: Record<string, string[]> = {
      draft: ['pending_approval', 'cancelled', 'archived'],
      pending_approval: ['approved', 'draft', 'cancelled', 'archived'],
      approved: ['signed', 'cancelled', 'archived'],
      signed: ['active', 'cancelled', 'archived'],
      active: ['cancelled', 'archived'],
      fully_paid: ['ownership_transferred', 'cancelled', 'archived'],
      cancelled: ['archived'],
      archived: [],
      ownership_transferred: ['archived'],
    };
    if (!allowed[current.status]?.includes(newStatus)) {
      throw new ValidationError(`Transition ${current.status} -> ${newStatus} not allowed`, 'status');
    }
    // owner-only for approval/cancel/activate/archive
    await sql.run(`UPDATE contracts SET status = ?, updated_at = ${NOW} WHERE id = ?`, [newStatus, id]);
    await activity.log({ subjectType: 'contract', subjectId: id, actor, action: 'contract_status_changed', fromState: current.status, toState: newStatus, detail: { note } });
    await contractApprovals.log(id, current.approvedVersionId, 'contract_status_changed', actor, note, { from: current.status, to: newStatus });
    return this.get(id);
  },
  async archive(id: number, reason: string | null, actor = DEFAULT_ACTOR): Promise<Contract | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (current.archivedAt) return current;
    await sql.run(`UPDATE contracts SET status = 'archived', archived_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`, [id]);
    await activity.log({ subjectType: 'contract', subjectId: id, actor, action: 'contract_archived', fromState: current.status, toState: 'archived', detail: { reason } });
    return this.get(id);
  },
  async flagOwnerReview(id: number, reason: string, actor = DEFAULT_ACTOR): Promise<Contract | null> {
    await sql.run(`UPDATE contracts SET owner_review_required = 1, owner_review_reason = ?, owner_review_raised_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`, [reason, id]);
    await activity.log({ subjectType: 'contract', subjectId: id, actor, action: 'contract_owner_review_flagged', detail: { reason } });
    return this.get(id);
  },
  async clearOwnerReview(id: number, actor = DEFAULT_ACTOR): Promise<Contract | null> {
    await sql.run(`UPDATE contracts SET owner_review_required = 0, owner_review_reason = NULL, owner_review_raised_at = NULL, updated_at = ${NOW} WHERE id = ?`, [id]);
    return this.get(id);
  },
  async recomputeStatus(id: number, actor = DEFAULT_ACTOR): Promise<Contract | null> {
    const contract = await this.get(id);
    if (!contract) return null;
    if (['cancelled', 'archived', 'ownership_transferred'].includes(contract.status)) return contract;
    // update overdue installments
    await sql.run(`UPDATE contract_installments SET status = 'overdue', updated_at = ${NOW}
      WHERE contract_id = ? AND status = 'scheduled' AND due_date < ${sql.nowExpr}`, [id]);
    const insts = await contractInstallments.list(id);
    const activeInsts = insts.filter(i => i.status !== 'cancelled' && i.status !== 'waived');
    const requiredTotal = activeInsts.reduce((s, i) => s + i.amountRwf, 0);
    let allPaid = activeInsts.length > 0;
    for (const inst of activeInsts) {
      const paid = await sumActiveAllocations(inst.id);
      if (paid < inst.amountRwf) { allPaid = false; break; }
    }
    const payments = await contractPayments.list(id);
    let effectiveCollected = 0;
    for (const p of payments) {
      if (p.status === 'reversed') continue;
      const revs = await contractReversals.listByPayment(p.id);
      const revAmt = revs.reduce((s, r) => s + r.amountRwf, 0);
      effectiveCollected += (p.amountRwf - revAmt);
    }
    const isFullyPaid = allPaid && effectiveCollected >= requiredTotal && activeInsts.length > 0;
    if (isFullyPaid && contract.status === 'active') {
      await sql.run(`UPDATE contracts SET status = 'fully_paid', updated_at = ${NOW} WHERE id = ?`, [id]);
      await activity.log({ subjectType: 'contract', subjectId: id, actor, action: 'contract_fully_paid', fromState: 'active', toState: 'fully_paid' });
      await contractApprovals.log(id, contract.approvedVersionId, 'contract_fully_paid', actor, null, { effectiveCollected, requiredTotal });
      // flag if completed transfer exists? no.
    } else if (!isFullyPaid && contract.status === 'fully_paid') {
      await sql.run(`UPDATE contracts SET status = 'active', updated_at = ${NOW} WHERE id = ?`, [id]);
      await activity.log({ subjectType: 'contract', subjectId: id, actor, action: 'contract_status_changed', fromState: 'fully_paid', toState: 'active', detail: { reason: 'recomputed' } });
    }
    // flag owner review if fully_paid/transfer completed and a reversal occurred reducing collected below required
    if (contract.status === 'ownership_transferred' || contract.ownerReviewRequired) {
      // check if reversal after transfer
    }
    return this.get(id);
  },
};

// ---------- contractVersions ----------
export const contractVersions = {
  async create(contractId: number, input: { termsJson: string; customRulesJson: string | null; createdBy: string }, actor = DEFAULT_ACTOR): Promise<ContractVersion> {
    const last = await sql.get<{ n: number }>('SELECT COALESCE(MAX(version_number),0) AS n FROM contract_versions WHERE contract_id = ?', [contractId]);
    const vn = Number(last?.n || 0) + 1;
    const hash = simpleHash(input.termsJson + (input.customRulesJson || ''));
    const id = await sql.insert(`INSERT INTO contract_versions
      (public_id, contract_id, version_number, content_hash, terms_json, custom_rules_json, language_set, created_by, status)
      VALUES (?,?,?,?,?,?, 'en+rw', ?, 'draft')`,
      [newPublicId('ver'), contractId, vn, hash, input.termsJson, input.customRulesJson, input.createdBy]);
    await activity.log({ subjectType: 'contract_version', subjectId: id, actor, action: 'contract_version_created', detail: { contractId, versionNumber: vn } });
    return this.get(id) as Promise<ContractVersion>;
  },
  async get(id: number): Promise<ContractVersion | null> {
    const row = await sql.get<any>('SELECT * FROM contract_versions WHERE id = ?', [id]);
    if (!row) return null;
    return {
      id: toReqNum(row.id), publicId: String(row.public_id), contractId: toReqNum(row.contract_id),
      versionNumber: toReqNum(row.version_number), contentHash: String(row.content_hash),
      termsJson: String(row.terms_json), customRulesJson: toText(row.custom_rules_json),
      languageSet: String(row.language_set), createdBy: String(row.created_by),
      createdAt: String(row.created_at), approvedBy: toText(row.approved_by), approvedAt: toText(row.approved_at),
      status: row.status as any, supersededById: row.superseded_by_id == null ? null : toReqNum(row.superseded_by_id),
    };
  },
  async list(contractId: number): Promise<ContractVersion[]> {
    const rows = await sql.all<any>('SELECT * FROM contract_versions WHERE contract_id = ? ORDER BY version_number DESC', [contractId]);
    const out: ContractVersion[] = [];
    for (const r of rows) { const v = await this.get(r.id); if (v) out.push(v); }
    return out;
  },
  async approve(id: number, actor: string): Promise<ContractVersion | null> {
    const v = await this.get(id);
    if (!v) return null;
    await sql.run(`UPDATE contract_versions SET status = 'approved', approved_by = ?, approved_at = ${NOW} WHERE id = ?`, [actor, id]);
    await sql.run(`UPDATE contracts SET approved_version_id = ?, updated_at = ${NOW} WHERE id = ?`, [id, v.contractId]);
    await activity.log({ subjectType: 'contract_version', subjectId: id, actor, action: 'contract_version_approved', detail: { contractId: v.contractId } });
    await contractApprovals.log(v.contractId, id, 'contract_version_approved', actor, null, { versionNumber: v.versionNumber });
    return this.get(id);
  },
  async supersede(id: number, supersededById: number, actor: string): Promise<void> {
    await sql.run(`UPDATE contract_versions SET status = 'superseded', superseded_by_id = ? WHERE id = ?`, [supersededById, id]);
    await activity.log({ subjectType: 'contract_version', subjectId: id, actor, action: 'contract_version_superseded', detail: { supersededById } });
  },
};

function simpleHash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) >>> 0; }
  return h.toString(16);
}

async function generateInstallments(contractId: number, agreed: number, deposit: number, termMonths: number | null, startDate: string | null) {
  const baseDate = startDate ? new Date(startDate) : new Date();
  let seq = 1;
  const insts: { type: InstallmentType; amount: number; due: Date }[] = [];
  if (deposit > 0) {
    insts.push({ type: 'deposit', amount: deposit, due: new Date(baseDate) });
    seq++;
  }
  const remaining = agreed - deposit;
  const n = termMonths && termMonths > 0 ? termMonths : (remaining > 0 ? 1 : 0);
  if (n > 0 && remaining > 0) {
    const monthly = Math.floor(remaining / n);
    const lastExtra = remaining - monthly * (n - 1) - monthly; // remainder on last
    // compute last = remaining - monthly*(n-1)
    const lastAmount = remaining - monthly * (n - 1);
    for (let i = 0; i < n; i++) {
      const amt = (i === n - 1) ? lastAmount : monthly;
      const due = new Date(baseDate);
      due.setMonth(due.getMonth() + (deposit > 0 ? i + 1 : i + (deposit > 0 ? 1 : 0)));
      // For deposit case, monthly starts month after deposit
      if (deposit === 0) due.setMonth(baseDate.getMonth() + (i + 1));
      else due.setMonth(baseDate.getMonth() + (i + 1));
      insts.push({ type: 'installment', amount: amt, due });
    }
  }
  // validate reconciliation
  const total = insts.reduce((s, i) => s + i.amount, 0);
  if (total !== agreed) {
    // adjust last installment
    if (insts.length > 0) {
      const diff = agreed - total;
      insts[insts.length - 1].amount += diff;
    }
  }
  for (let i = 0; i < insts.length; i++) {
    const it = insts[i];
    await sql.insert(`INSERT INTO contract_installments
      (public_id, contract_id, sequence, installment_type, due_date, amount_rwf, status)
      VALUES (?,?,?,?,?,?, 'scheduled')`,
      [newPublicId('ins'), contractId, i + 1, it.type, it.due.toISOString().slice(0, 10), it.amount]);
  }
}

// ---------- contractInstallments ----------
export const contractInstallments = {
  async list(contractId: number): Promise<ContractInstallment[]> {
    const rows = await sql.all<any>('SELECT * FROM contract_installments WHERE contract_id = ? ORDER BY sequence ASC', [contractId]);
    return rows.map((r: any) => ({
      id: toReqNum(r.id), publicId: String(r.public_id), contractId: toReqNum(r.contract_id),
      sequence: toReqNum(r.sequence), installmentType: r.installment_type as InstallmentType,
      dueDate: String(r.due_date), amountRwf: toReqNum(r.amount_rwf), status: r.status as any,
      waivedReason: toText(r.waived_reason), waivedBy: toText(r.waived_by), waivedAt: toText(r.waived_at),
      createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    }));
  },
  async get(id: number): Promise<ContractInstallment | null> {
    const r = await sql.get<any>('SELECT * FROM contract_installments WHERE id = ?', [id]);
    if (!r) return null;
    const list = await this.list(r.contract_id);
    return list.find(i => i.id === id) || null;
  },
  async waive(id: number, reason: string, actor: string): Promise<ContractInstallment | null> {
    const inst = await this.get(id);
    if (!inst) return null;
    await sql.run(`UPDATE contract_installments SET status = 'waived', waived_reason = ?, waived_by = ?, waived_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`, [reason, actor, id]);
    await activity.log({ subjectType: 'contract_installment', subjectId: id, actor, action: 'contract_installment_waived', detail: { reason, contractId: inst.contractId } });
    return this.get(id);
  },
  async cancel(id: number, actor: string): Promise<ContractInstallment | null> {
    await sql.run(`UPDATE contract_installments SET status = 'cancelled', updated_at = ${NOW} WHERE id = ?`, [id]);
    return this.get(id);
  },
};

// ---------- contractPayments ----------
export const contractPayments = {
  async create(input: { contractId: number; amountRwf: number; receivedAt: string; paymentReference: string; receivedFrom?: string | null; paymentMethod?: string | null; evidenceNote?: string | null; recordedBy: string }): Promise<ContractPayment> {
    const id = await sql.insert(`INSERT INTO contract_payments
      (public_id, contract_id, amount_rwf, received_at, payment_reference, received_from, payment_method, evidence_note, recorded_by, status)
      VALUES (?,?,?,?,?,?,?,?,?, 'recorded')`,
      [newPublicId('pay'), input.contractId, input.amountRwf, input.receivedAt, input.paymentReference, input.receivedFrom ?? null, input.paymentMethod ?? null, input.evidenceNote ?? null, input.recordedBy]);
    await activity.log({ subjectType: 'contract_payment', subjectId: id, actor: input.recordedBy, action: 'contract_payment_recorded', detail: { contractId: input.contractId, amountRwf: input.amountRwf, reference: input.paymentReference } });
    const p = await this.get(id);
    if (!p) throw new Error('payment not persisted');
    return p;
  },
  async get(id: number): Promise<ContractPayment | null> {
    const r = await sql.get<any>('SELECT * FROM contract_payments WHERE id = ?', [id]);
    if (!r) return null;
    return {
      id: toReqNum(r.id), publicId: String(r.public_id), contractId: toReqNum(r.contract_id),
      amountRwf: toReqNum(r.amount_rwf), receivedAt: String(r.received_at), paymentReference: String(r.payment_reference),
      receivedFrom: toText(r.received_from), paymentMethod: toText(r.payment_method), evidenceNote: toText(r.evidence_note),
      recordedBy: String(r.recorded_by), status: r.status as PaymentStatus, reversedAt: toText(r.reversed_at),
      reversalReason: toText(r.reversal_reason), createdAt: String(r.created_at),
    };
  },
  async list(contractId: number): Promise<ContractPayment[]> {
    const rows = await sql.all<any>('SELECT * FROM contract_payments WHERE contract_id = ? ORDER BY received_at DESC, id DESC', [contractId]);
    const out: ContractPayment[] = [];
    for (const r of rows) { const p = await this.get(r.id); if (p) out.push(p); }
    return out;
  },
  async updateStatus(id: number, status: PaymentStatus): Promise<void> {
    await sql.run(`UPDATE contract_payments SET status = ? WHERE id = ?`, [status, id]);
  },
  async markReversed(id: number, reason: string): Promise<void> {
    await sql.run(`UPDATE contract_payments SET status = 'reversed', reversed_at = ${NOW}, reversal_reason = ? WHERE id = ?`, [reason, id]);
  },
};

// ---------- contractAllocations ----------
export const contractAllocations = {
  async allocate(input: { contractId: number; paymentId: number; installmentId: number; amountRwf: number; allocatedBy: string }): Promise<ContractAllocation> {
    const id = await sql.insert(`INSERT INTO contract_payment_allocations
      (public_id, contract_id, payment_id, installment_id, allocated_amount_rwf, allocated_by, status)
      VALUES (?,?,?,?,?,?, 'active')`,
      [newPublicId('alc'), input.contractId, input.paymentId, input.installmentId, input.amountRwf, input.allocatedBy]);
    await activity.log({ subjectType: 'contract_payment_allocation', subjectId: id, actor: input.allocatedBy, action: 'contract_payment_allocated', detail: { contractId: input.contractId, paymentId: input.paymentId, installmentId: input.installmentId, amountRwf: input.amountRwf } });
    return this.get(id) as Promise<ContractAllocation>;
  },
  async get(id: number): Promise<ContractAllocation | null> {
    const r = await sql.get<any>('SELECT * FROM contract_payment_allocations WHERE id = ?', [id]);
    if (!r) return null;
    return {
      id: toReqNum(r.id), publicId: String(r.public_id), contractId: toReqNum(r.contract_id),
      paymentId: toReqNum(r.payment_id), installmentId: toReqNum(r.installment_id),
      allocatedAmountRwf: toReqNum(r.allocated_amount_rwf), allocatedBy: String(r.allocated_by),
      allocatedAt: String(r.allocated_at), status: r.status as AllocationStatus,
      reversedAt: toText(r.reversed_at), reversalReason: toText(r.reversal_reason), reversedBy: toText(r.reversed_by),
    };
  },
  async listByPayment(paymentId: number): Promise<ContractAllocation[]> {
    const rows = await sql.all<any>('SELECT * FROM contract_payment_allocations WHERE payment_id = ? ORDER BY id ASC', [paymentId]);
    const out: ContractAllocation[] = [];
    for (const r of rows) { const a = await this.get(r.id); if (a) out.push(a); }
    return out;
  },
  async listByInstallment(installmentId: number): Promise<ContractAllocation[]> {
    const rows = await sql.all<any>('SELECT * FROM contract_payment_allocations WHERE installment_id = ? ORDER BY id ASC', [installmentId]);
    const out: ContractAllocation[] = [];
    for (const r of rows) { const a = await this.get(r.id); if (a) out.push(a); }
    return out;
  },
  async listByContract(contractId: number): Promise<ContractAllocation[]> {
    const rows = await sql.all<any>('SELECT * FROM contract_payment_allocations WHERE contract_id = ? ORDER BY id ASC', [contractId]);
    const out: ContractAllocation[] = [];
    for (const r of rows) { const a = await this.get(r.id); if (a) out.push(a); }
    return out;
  },
  async activeAllocatedForPayment(paymentId: number): Promise<number> {
    const row = await sql.get<{ n: number }>("SELECT COALESCE(SUM(allocated_amount_rwf),0) AS n FROM contract_payment_allocations WHERE payment_id = ? AND status = 'active'", [paymentId]);
    return toReqNum(row?.n);
  },
  async activeAllocatedForInstallment(installmentId: number): Promise<number> {
    const row = await sql.get<{ n: number }>("SELECT COALESCE(SUM(allocated_amount_rwf),0) AS n FROM contract_payment_allocations WHERE installment_id = ? AND status = 'active'", [installmentId]);
    return toReqNum(row?.n);
  },
  async reverse(id: number, reason: string, actor: string): Promise<ContractAllocation | null> {
    await sql.run(`UPDATE contract_payment_allocations SET status = 'reversed', reversed_at = ${NOW}, reversal_reason = ?, reversed_by = ? WHERE id = ?`, [reason, actor, id]);
    await activity.log({ subjectType: 'contract_payment_allocation', subjectId: id, actor, action: 'contract_payment_allocation_reversed', detail: { reason } });
    return this.get(id);
  },
};

// ---------- contractReversals ----------
export const contractReversals = {
  async create(input: { contractId: number; paymentId: number; reversalType: ReversalType; amountRwf: number; reason: string; reversedBy: string; evidenceNote?: string | null }): Promise<ContractReversal> {
    const id = await sql.insert(`INSERT INTO contract_payment_reversals
      (public_id, contract_id, payment_id, reversal_type, amount_rwf, reason, reversed_by, evidence_note, status)
      VALUES (?,?,?,?,?,?,?,?, 'recorded')`,
      [newPublicId('rev'), input.contractId, input.paymentId, input.reversalType, input.amountRwf, input.reason, input.reversedBy, input.evidenceNote ?? null]);
    return this.get(id) as Promise<ContractReversal>;
  },
  async get(id: number): Promise<ContractReversal | null> {
    const r = await sql.get<any>('SELECT * FROM contract_payment_reversals WHERE id = ?', [id]);
    if (!r) return null;
    return {
      id: toReqNum(r.id), publicId: String(r.public_id), contractId: toReqNum(r.contract_id),
      paymentId: toReqNum(r.payment_id), reversalType: r.reversal_type as ReversalType, amountRwf: toReqNum(r.amount_rwf),
      reason: String(r.reason), reversedBy: String(r.reversed_by), reversedAt: String(r.reversed_at),
      evidenceNote: toText(r.evidence_note), status: r.status as ReversalStatus,
    };
  },
  async listByPayment(paymentId: number): Promise<ContractReversal[]> {
    const rows = await sql.all<any>('SELECT * FROM contract_payment_reversals WHERE payment_id = ? ORDER BY id ASC', [paymentId]);
    const out: ContractReversal[] = [];
    for (const r of rows) { const x = await this.get(r.id); if (x) out.push(x); }
    return out;
  },
  async listByContract(contractId: number): Promise<ContractReversal[]> {
    const rows = await sql.all<any>('SELECT * FROM contract_payment_reversals WHERE contract_id = ? ORDER BY id ASC', [contractId]);
    const out: ContractReversal[] = [];
    for (const r of rows) { const x = await this.get(r.id); if (x) out.push(x); }
    return out;
  },
  async markApplied(id: number): Promise<void> {
    await sql.run(`UPDATE contract_payment_reversals SET status = 'applied' WHERE id = ?`, [id]);
  },
};

// ---------- contractDocuments ----------
export const contractDocuments = {
  async add(input: { contractId: number; contractVersionId: number; language: string; documentType: string; storageKey: string; contentHash?: string | null; createdBy: string }): Promise<ContractDocument> {
    const id = await sql.insert(`INSERT INTO contract_documents
      (public_id, contract_id, contract_version_id, language, document_type, storage_key, content_hash, status, created_by)
      VALUES (?,?,?,?,?,?,?, 'draft', ?)`,
      [newPublicId('doc'), input.contractId, input.contractVersionId, input.language, input.documentType, input.storageKey, input.contentHash ?? null, input.createdBy]);
    return this.get(id) as Promise<ContractDocument>;
  },
  async get(id: number): Promise<ContractDocument | null> {
    const r = await sql.get<any>('SELECT * FROM contract_documents WHERE id = ?', [id]);
    if (!r) return null;
    return {
      id: toReqNum(r.id), publicId: String(r.public_id), contractId: toReqNum(r.contract_id),
      contractVersionId: toReqNum(r.contract_version_id), language: String(r.language),
      documentType: String(r.document_type), storageKey: String(r.storage_key), contentHash: toText(r.content_hash),
      status: r.status as any, issuedAt: toText(r.issued_at), signedAt: toText(r.signed_at),
      signedBy: toText(r.signed_by), verifiedBy: toText(r.verified_by), verifiedAt: toText(r.verified_at),
      createdBy: String(r.created_by), createdAt: String(r.created_at),
    };
  },
  async list(contractId: number): Promise<ContractDocument[]> {
    const rows = await sql.all<any>('SELECT * FROM contract_documents WHERE contract_id = ? ORDER BY id ASC', [contractId]);
    const out: ContractDocument[] = [];
    for (const r of rows) { const d = await this.get(r.id); if (d) out.push(d); }
    return out;
  },
  async issue(id: number, actor: string): Promise<ContractDocument | null> {
    await sql.run(`UPDATE contract_documents SET status = 'issued', issued_at = ${NOW} WHERE id = ? AND status = 'draft'`, [id]);
    const d = await this.get(id);
    if (d) await activity.log({ subjectType: 'contract_document', subjectId: id, actor, action: 'contract_document_issued', detail: { contractId: d.contractId } });
    return d;
  },
  async sign(id: number, signedBy: string, actor: string): Promise<ContractDocument | null> {
    const d = await this.get(id);
    if (!d || d.status === 'signed' || d.status === 'archived') return d;
    await sql.run(`UPDATE contract_documents SET status = 'signed', signed_at = ${NOW}, signed_by = ? WHERE id = ?`, [signedBy, id]);
    await activity.log({ subjectType: 'contract_document', subjectId: id, actor, action: 'contract_document_signed', detail: { contractId: d.contractId, language: d.language } });
    return this.get(id);
  },
  async archive(id: number, actor: string): Promise<ContractDocument | null> {
    await sql.run(`UPDATE contract_documents SET status = 'archived' WHERE id = ?`, [id]);
    const d = await this.get(id);
    if (d) await activity.log({ subjectType: 'contract_document', subjectId: id, actor, action: 'contract_document_archived', detail: { contractId: d.contractId } });
    return d;
  },
};

// ---------- contractApprovals ----------
export const contractApprovals = {
  async log(contractId: number, versionId: number | null, action: string, actor: string, note: string | null = null, detail: unknown = null): Promise<void> {
    await sql.insert(`INSERT INTO contract_approval_history
      (public_id, contract_id, contract_version_id, action, actor, note, detail_json)
      VALUES (?,?,?,?,?,?,?)`,
      [newPublicId('apv'), contractId, versionId, action, actor, note, detail ? JSON.stringify(detail) : null]);
  },
  async list(contractId: number): Promise<ContractApprovalEvent[]> {
    const rows = await sql.all<any>('SELECT * FROM contract_approval_history WHERE contract_id = ? ORDER BY occurred_at ASC, id ASC', [contractId]);
    return rows.map((r: any) => ({
      id: toReqNum(r.id), publicId: String(r.public_id), contractId: toReqNum(r.contract_id),
      contractVersionId: r.contract_version_id == null ? null : toReqNum(r.contract_version_id),
      action: String(r.action), actor: String(r.actor), occurredAt: String(r.occurred_at),
      note: toText(r.note), detailJson: toText(r.detail_json),
    }));
  },
};

// ---------- contractTransfers ----------
export const contractTransfers = {
  async create(input: {
    contractId: number; physicalVehicleId: number; registeredOwnerType: string; registeredOwnerName: string;
    registeredOwnerIdType?: string | null; registeredOwnerIdNumber?: string | null; registeredOwnerPhone?: string | null;
    registeredOwnerAddress?: string | null; intendedNewOwnerCustomerId?: number | null; intendedNewOwnerName?: string | null;
    initiatedBy: string; authorizationStorageKey?: string | null; undertakingStorageKey?: string | null;
    evidenceStorageKeys?: string | null; responsiblePerson?: string | null;
  }): Promise<ContractOwnershipTransfer> {
    const id = await sql.insert(`INSERT INTO contract_ownership_transfers
      (public_id, contract_id, physical_vehicle_id, registered_owner_type, registered_owner_name,
       registered_owner_id_type, registered_owner_id_number, registered_owner_phone, registered_owner_address,
       intended_new_owner_customer_id, intended_new_owner_name, status, initiated_by,
       authorization_storage_key, undertaking_storage_key, evidence_storage_keys, responsible_person)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [newPublicId('trf'), input.contractId, input.physicalVehicleId, input.registeredOwnerType, input.registeredOwnerName,
       input.registeredOwnerIdType ?? null, input.registeredOwnerIdNumber ?? null, input.registeredOwnerPhone ?? null,
       input.registeredOwnerAddress ?? null, input.intendedNewOwnerCustomerId ?? null, input.intendedNewOwnerName ?? null,
       'pending', input.initiatedBy, input.authorizationStorageKey ?? null, input.undertakingStorageKey ?? null,
       input.evidenceStorageKeys ?? null, input.responsiblePerson ?? null]);
    await activity.log({ subjectType: 'contract_ownership_transfer', subjectId: id, actor: input.initiatedBy, action: 'contract_ownership_transfer_initiated', detail: { contractId: input.contractId } });
    return this.get(id) as Promise<ContractOwnershipTransfer>;
  },
  async get(id: number): Promise<ContractOwnershipTransfer | null> {
    const r = await sql.get<any>('SELECT * FROM contract_ownership_transfers WHERE id = ?', [id]);
    if (!r) return null;
    return {
      id: toReqNum(r.id), publicId: String(r.public_id), contractId: toReqNum(r.contract_id),
      physicalVehicleId: toReqNum(r.physical_vehicle_id), registeredOwnerType: String(r.registered_owner_type),
      registeredOwnerName: String(r.registered_owner_name), registeredOwnerIdType: toText(r.registered_owner_id_type),
      registeredOwnerIdNumber: toText(r.registered_owner_id_number), registeredOwnerPhone: toText(r.registered_owner_phone),
      registeredOwnerAddress: toText(r.registered_owner_address),
      intendedNewOwnerCustomerId: r.intended_new_owner_customer_id == null ? null : toReqNum(r.intended_new_owner_customer_id),
      intendedNewOwnerName: toText(r.intended_new_owner_name), status: r.status as any,
      initiatedBy: String(r.initiated_by), initiatedAt: String(r.initiated_at),
      authorizationStorageKey: toText(r.authorization_storage_key), undertakingStorageKey: toText(r.undertaking_storage_key),
      evidenceStorageKeys: toText(r.evidence_storage_keys), verifiedBy: toText(r.verified_by),
      verifiedAt: toText(r.verified_at), verificationNote: toText(r.verification_note),
      responsiblePerson: toText(r.responsible_person), completionDate: toText(r.completion_date),
      cancellationReason: toText(r.cancellation_reason), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
    };
  },
  async list(contractId: number): Promise<ContractOwnershipTransfer[]> {
    const rows = await sql.all<any>('SELECT * FROM contract_ownership_transfers WHERE contract_id = ? ORDER BY id ASC', [contractId]);
    const out: ContractOwnershipTransfer[] = [];
    for (const r of rows) { const t = await this.get(r.id); if (t) out.push(t); }
    return out;
  },
  async updateStatus(id: number, status: string, actor: string, note?: string | null): Promise<ContractOwnershipTransfer | null> {
    const t = await this.get(id);
    if (!t) return null;
    await sql.run(`UPDATE contract_ownership_transfers SET status = ?, updated_at = ${NOW} WHERE id = ?`, [status, id]);
    if (status === 'verified') {
      await sql.run(`UPDATE contract_ownership_transfers SET verified_by = ?, verified_at = ${NOW}, verification_note = ? WHERE id = ?`, [actor, note ?? null, id]);
    }
    if (status === 'completed') {
      await sql.run(`UPDATE contract_ownership_transfers SET completion_date = ${NOW} WHERE id = ?`, [id]);
      // mark contract ownership_transferred
      await sql.run(`UPDATE contracts SET status = 'ownership_transferred', updated_at = ${NOW} WHERE id = ?`, [t.contractId]);
      await activity.log({ subjectType: 'contract', subjectId: t.contractId, actor, action: 'contract_status_changed', fromState: 'fully_paid', toState: 'ownership_transferred' });
    }
    await activity.log({ subjectType: 'contract_ownership_transfer', subjectId: id, actor, action: status === 'completed' ? 'contract_ownership_transfer_completed' : (status === 'verified' ? 'contract_ownership_transfer_verified' : 'contract_status_changed'), detail: { status, note } });
    await contractApprovals.log(t.contractId, null, 'contract_ownership_transfer_' + status, actor, note ?? null, { transferId: id });
    return this.get(id);
  },
  async cancel(id: number, reason: string, actor: string): Promise<ContractOwnershipTransfer | null> {
    await sql.run(`UPDATE contract_ownership_transfers SET status = 'cancelled', cancellation_reason = ?, updated_at = ${NOW} WHERE id = ?`, [reason, id]);
    const t = await this.get(id);
    if (t) await activity.log({ subjectType: 'contract_ownership_transfer', subjectId: id, actor, action: 'contract_ownership_transfer_cancelled', detail: { reason } });
    return t;
  },
};

// ---------- contractCommissionLinks ----------
export const contractCommissionLinks = {
  async link(contractId: number, commissionCaseId: number, linkedBy: string, note?: string | null): Promise<ContractCommissionLink> {
    const id = await sql.insert(`INSERT INTO contract_commission_links
      (public_id, contract_id, commission_case_id, linked_by, note)
      VALUES (?,?,?,?,?)`,
      [newPublicId('lnk'), contractId, commissionCaseId, linkedBy, note ?? null]);
    await activity.log({ subjectType: 'contract_commission_link', subjectId: id, actor: linkedBy, action: 'contract_commission_linked', detail: { contractId, commissionCaseId } });
    await contractApprovals.log(contractId, null, 'contract_commission_linked', linkedBy, note ?? null, { commissionCaseId });
    return this.get(id) as Promise<ContractCommissionLink>;
  },
  async get(id: number): Promise<ContractCommissionLink | null> {
    const r = await sql.get<any>('SELECT * FROM contract_commission_links WHERE id = ?', [id]);
    if (!r) return null;
    return {
      id: toReqNum(r.id), publicId: String(r.public_id), contractId: toReqNum(r.contract_id),
      commissionCaseId: toReqNum(r.commission_case_id), linkedBy: String(r.linked_by),
      linkedAt: String(r.linked_at), note: toText(r.note),
    };
  },
  async list(contractId: number): Promise<ContractCommissionLink[]> {
    const rows = await sql.all<any>('SELECT * FROM contract_commission_links WHERE contract_id = ? ORDER BY id ASC', [contractId]);
    const out: ContractCommissionLink[] = [];
    for (const r of rows) { const x = await this.get(r.id); if (x) out.push(x); }
    return out;
  },
  async unlink(id: number, actor: string): Promise<boolean> {
    const row = await sql.get<any>('SELECT * FROM contract_commission_links WHERE id = ?', [id]);
    if (!row) return false;
    await sql.run('DELETE FROM contract_commission_links WHERE id = ?', [id]);
    await activity.log({ subjectType: 'contract_commission_link', subjectId: id, actor, action: 'contract_commission_unlinked', detail: { contractId: row.contract_id, commissionCaseId: row.commission_case_id } });
    return true;
  },
};

// ---------- calculation helpers ----------
export async function sumActiveAllocations(installmentId: number): Promise<number> {
  const row = await sql.get<{ n: number }>("SELECT COALESCE(SUM(allocated_amount_rwf),0) AS n FROM contract_payment_allocations WHERE installment_id = ? AND status = 'active'", [installmentId]);
  return toReqNum(row?.n);
}

export async function effectivePaymentAmount(paymentId: number): Promise<number> {
  const p = await contractPayments.get(paymentId);
  if (!p) return 0;
  const revs = await contractReversals.listByPayment(paymentId);
  const revAmt = revs.reduce((s, r) => s + r.amountRwf, 0);
  return p.amountRwf - revAmt;
}

export async function recomputeContractStatus(contractId: number, actor = DEFAULT_ACTOR): Promise<Contract | null> {
  return contracts.recomputeStatus(contractId, actor);
}

// flag owner review if a reversal occurs after a completed transfer
export async function flagReversalAfterTransfer(contractId: number, reason: string, actor: string): Promise<void> {
  const transfers = await contractTransfers.list(contractId);
  const completed = transfers.some(t => t.status === 'completed');
  if (completed) {
    await contracts.flagOwnerReview(contractId, `Reversal after completed ownership transfer: ${reason}`, actor);
  }
}
