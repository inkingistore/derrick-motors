import type { Car, CarFinancing, FinancingMethod, FinancingMethodConfig } from '../types';

export const FINANCING_METHODS: FinancingMethod[] = ['cash', 'tungaTaxi', 'tungaIyawe', 'withoutBank'];

export const METHOD_LABELS: Record<FinancingMethod, string> = {
  cash: 'Cash',
  tungaTaxi: 'Tunga Taxi',
  tungaIyawe: 'Tunga Iyawe',
  withoutBank: 'Without Bank / Direct Installment',
};

/**
 * Current business rules. These are defaults only: an admin can override the
 * deposit percentage per vehicle, and every published figure is shown as
 * indicative until the requirements are marked verified.
 */
export const DEFAULT_DEPOSIT_PERCENT: Partial<Record<FinancingMethod, number>> = {
  tungaTaxi: 10,
  tungaIyawe: 20,
};

/**
 * Draft checklists. These are generic placeholders, NOT confirmed legal or
 * provider requirements. They are published only as clearly-marked drafts and
 * must be edited and verified by an authorised admin before they count as
 * official guidance.
 */
export const DRAFT_DOCUMENTS: Record<FinancingMethod, string[]> = {
  cash: [],
  tungaTaxi: ['Valid national ID', 'Driving licence', 'Proof of income'],
  tungaIyawe: ['Valid national ID', 'Proof of income', 'Bank or mobile-money statements'],
  withoutBank: ['Valid national ID', 'Proof of address', 'Guarantor or referee details'],
};

export const FINANCING_DISCLAIMER =
  'Financing is subject to approval and verification. Approval is not guaranteed. ' +
  'Figures and requirements shown are indicative and are confirmed in writing before you commit.';

export const DRAFT_NOTICE =
  'Draft — these requirements have not yet been verified by DERRICK Motors.';

export class FinancingValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FinancingValidationError';
  }
}

export interface PublicFinancingOption {
  method: FinancingMethod;
  name: string;
  depositPercent: number | null;
  upfront: number | null;
  remaining: number | null;
  repaymentMonths: number | null;
  monthlyPayment: number | null;
  extraCharges: string;
  documents: string[];
  eligibility: string;
  conditions: string;
  instructions: string;
  verified: boolean;
  verifiedAt: string | null;
  draft: boolean;
  draftNotice: string | null;
  disclaimer: string;
}

function boolish(v: unknown): boolean {
  return v === true || v === 'true' || v === 1 || v === '1' || v === 'on';
}

function strField(v: unknown): string {
  if (v === undefined || v === null) return '';
  return String(v).trim();
}

function todayISODate(): string {
  return new Date().toISOString().slice(0, 10);
}

function numOrNull(
  v: unknown,
  label: string,
  opts: { min?: number; max?: number; integer?: boolean } = {}
): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  if (!Number.isFinite(n)) {
    throw new FinancingValidationError(`${label} must be a number`);
  }
  if (opts.integer && !Number.isInteger(n)) {
    throw new FinancingValidationError(`${label} must be a whole number`);
  }
  if (opts.min !== undefined && n < opts.min) {
    throw new FinancingValidationError(`${label} cannot be less than ${opts.min}`);
  }
  if (opts.max !== undefined && n > opts.max) {
    throw new FinancingValidationError(`${label} cannot be more than ${opts.max}`);
  }
  return n;
}

function documentsFrom(v: unknown, method: FinancingMethod): string[] {
  const list = Array.isArray(v)
    ? v.map((x) => strField(x)).filter(Boolean)
    : [];
  if (list.length) return list.slice(0, 30);
  return DRAFT_DOCUMENTS[method].slice();
}

function legacyEnabled(fin: Record<string, unknown>, method: FinancingMethod): boolean {
  if (method === 'cash') return fin.cash !== false;
  return boolish(fin[method]);
}

/**
 * Builds a complete, validated financing configuration from whatever the admin
 * form (or a legacy record) contains. Throws FinancingValidationError on bad
 * financial values. Never trusts the client for correctness.
 */
export function normalizeFinancing(raw: unknown): CarFinancing {
  const r: Record<string, unknown> = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawMethods: Record<string, unknown> =
    r.methods && typeof r.methods === 'object' ? (r.methods as Record<string, unknown>) : {};

  const methods: Partial<Record<FinancingMethod, FinancingMethodConfig>> = {};

  for (const method of FINANCING_METHODS) {
    const label = METHOD_LABELS[method];
    const mc: Record<string, unknown> =
      rawMethods[method] && typeof rawMethods[method] === 'object'
        ? (rawMethods[method] as Record<string, unknown>)
        : {};

    const enabled = 'enabled' in mc ? boolish(mc.enabled) : legacyEnabled(r, method);

    // Legacy Without Bank fields are folded into the unified configuration.
    const legacyUpfront = method === 'withoutBank' ? r.withoutBankUpfront : undefined;
    const legacyMonths = method === 'withoutBank' ? r.withoutBankPeriodMonths : undefined;
    const legacyMonthly = method === 'withoutBank' ? r.withoutBankMonthlyPayment : undefined;
    const legacyRemaining = method === 'withoutBank' ? r.withoutBankRemaining : undefined;
    const legacyNotes = method === 'withoutBank' ? r.withoutBankNotes : undefined;

    let depositPercent = numOrNull(mc.depositPercent, `${label} deposit percentage`, { min: 0, max: 100 });
    if (
      depositPercent === null &&
      enabled &&
      (method === 'tungaTaxi' || method === 'tungaIyawe') &&
      DEFAULT_DEPOSIT_PERCENT[method] != null
    ) {
      depositPercent = DEFAULT_DEPOSIT_PERCENT[method]!;
    }
    if (method === 'cash') depositPercent = null;

    const upfrontAmount = numOrNull(mc.upfrontAmount ?? legacyUpfront, `${label} upfront amount`, { min: 0 });
    const remaining = numOrNull(mc.remaining ?? legacyRemaining, `${label} remaining balance`, { min: 0 });
    const repaymentMonths = numOrNull(mc.repaymentMonths ?? legacyMonths, `${label} repayment period`, {
      min: 0,
      integer: true,
    });
    const monthlyPayment = numOrNull(mc.monthlyPayment ?? legacyMonthly, `${label} monthly payment`, { min: 0 });

    const conditions = strField(mc.conditions) || strField(legacyNotes);

    const verified = boolish(mc.verified);
    const verifiedAt = strField(mc.verifiedAt) || (verified ? todayISODate() : null);

    methods[method] = {
      enabled,
      depositPercent,
      upfrontAmount,
      remaining,
      repaymentMonths,
      monthlyPayment,
      extraCharges: strField(mc.extraCharges),
      documents: documentsFrom(mc.documents, method),
      eligibility: strField(mc.eligibility),
      conditions,
      instructions: strField(mc.instructions),
      verified,
      verifiedAt,
    };
  }

  const wb = methods.withoutBank!;
  return {
    cash: methods.cash!.enabled,
    tungaTaxi: methods.tungaTaxi!.enabled,
    tungaIyawe: methods.tungaIyawe!.enabled,
    withoutBank: wb.enabled,
    // Legacy mirrors, so older code paths and stored records stay coherent.
    withoutBankUpfront: wb.upfrontAmount,
    withoutBankPeriodMonths: wb.repaymentMonths,
    withoutBankMonthlyPayment: wb.monthlyPayment,
    withoutBankRemaining: wb.remaining,
    withoutBankNotes: wb.conditions,
    methods,
  };
}

function optionFromConfig(
  method: FinancingMethod,
  price: number,
  cfg: FinancingMethodConfig
): PublicFinancingOption {
  const p = price;
  let upfront: number | null = null;
  let remaining: number | null = null;
  let depositPercent: number | null = cfg.depositPercent;

  if (method === 'cash') {
    upfront = p;
    remaining = 0;
    depositPercent = null;
  } else if (method === 'tungaTaxi' || method === 'tungaIyawe') {
    if (cfg.upfrontAmount != null) {
      upfront = cfg.upfrontAmount;
    } else if (depositPercent != null) {
      upfront = Math.round((p * depositPercent) / 100);
    } else if (DEFAULT_DEPOSIT_PERCENT[method] != null) {
      depositPercent = DEFAULT_DEPOSIT_PERCENT[method]!;
      upfront = Math.round((p * depositPercent) / 100);
    } else {
      upfront = 0;
    }
    remaining = cfg.remaining != null ? cfg.remaining : Math.max(0, p - upfront);
  } else {
    // Without Bank: admin-configured amount and terms; no universal percentage.
    upfront = cfg.upfrontAmount;
    remaining =
      cfg.remaining != null
        ? cfg.remaining
        : upfront != null
          ? Math.max(0, p - upfront)
          : null;
  }

  const verified = cfg.verified === true;
  return {
    method,
    name: METHOD_LABELS[method],
    depositPercent,
    upfront,
    remaining,
    repaymentMonths: cfg.repaymentMonths,
    monthlyPayment: cfg.monthlyPayment,
    extraCharges: cfg.extraCharges,
    documents: cfg.documents,
    eligibility: cfg.eligibility,
    conditions: cfg.conditions,
    instructions: cfg.instructions,
    verified,
    verifiedAt: cfg.verifiedAt,
    draft: !verified,
    draftNotice: verified ? null : DRAFT_NOTICE,
    disclaimer: FINANCING_DISCLAIMER,
  };
}

/**
 * Customer-facing, computed view of the financing methods enabled for a car.
 * Only enabled methods are returned, so a hidden/disabled option can never be
 * shown as available.
 */
export function computeFinancingSummary(
  price: number,
  financing?: CarFinancing | null
): PublicFinancingOption[] {
  const p = Number(price) || 0;
  const fin: Record<string, unknown> = financing && typeof financing === 'object' ? (financing as Record<string, unknown>) : {};
  const methods: Record<string, unknown> =
    fin.methods && typeof fin.methods === 'object' ? (fin.methods as Record<string, unknown>) : {};

  const out: PublicFinancingOption[] = [];
  for (const method of FINANCING_METHODS) {
    const raw = methods[method];
    let cfg: FinancingMethodConfig;
    if (raw && typeof raw === 'object') {
      cfg = raw as FinancingMethodConfig;
      if (typeof cfg.enabled !== 'boolean') cfg = { ...cfg, enabled: legacyEnabled(fin, method) };
    } else {
      // No unified config yet: synthesise one from the legacy flags.
      cfg = {
        enabled: legacyEnabled(fin, method),
        depositPercent: null,
        upfrontAmount:
          method === 'withoutBank' && fin.withoutBankUpfront != null ? Number(fin.withoutBankUpfront) : null,
        remaining:
          method === 'withoutBank' && fin.withoutBankRemaining != null ? Number(fin.withoutBankRemaining) : null,
        repaymentMonths:
          method === 'withoutBank' && fin.withoutBankPeriodMonths != null
            ? Number(fin.withoutBankPeriodMonths)
            : null,
        monthlyPayment:
          method === 'withoutBank' && fin.withoutBankMonthlyPayment != null
            ? Number(fin.withoutBankMonthlyPayment)
            : null,
        extraCharges: '',
        documents: DRAFT_DOCUMENTS[method].slice(),
        eligibility: '',
        conditions: method === 'withoutBank' ? strField(fin.withoutBankNotes) : '',
        instructions: '',
        verified: false,
        verifiedAt: null,
      };
    }
    if (!cfg.enabled) continue;
    out.push(optionFromConfig(method, p, cfg));
  }
  return out;
}

export interface CarWithFinancing extends Car {
  financingSummary: PublicFinancingOption[];
}

/** Adds the computed customer-facing summary to a car for the public API. */
export function withFinancingSummary(car: Car): CarWithFinancing {
  return { ...car, financingSummary: computeFinancingSummary(Number(car.price) || 0, car.financing) };
}
