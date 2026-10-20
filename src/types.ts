export type FinancingMethod = 'cash' | 'tungaTaxi' | 'tungaIyawe' | 'withoutBank';

/**
 * Per-vehicle configuration for one financing method. Held inside the car's
 * JSON document, so no database migration is needed when it changes.
 */
export interface FinancingMethodConfig {
  enabled: boolean;
  /** Percentage of the vehicle price paid upfront (Tunga Taxi/Iyawe). */
  depositPercent: number | null;
  /** Fixed upfront amount in RWF (Without Bank, or an override anywhere). */
  upfrontAmount: number | null;
  /** Remaining balance in RWF; derived from the price when omitted. */
  remaining: number | null;
  repaymentMonths: number | null;
  monthlyPayment: number | null;
  /** Additional charges, free text. */
  extraCharges: string;
  /** Required-document checklist. */
  documents: string[];
  /** Eligibility notes / conditions for qualifying. */
  eligibility: string;
  /** Important conditions the customer must read. */
  conditions: string;
  /** Customer-facing instructions. */
  instructions: string;
  /** Set by an authorised admin once the requirements are confirmed. */
  verified: boolean;
  /** Date the requirements were last verified (YYYY-MM-DD). */
  verifiedAt: string | null;
}

export interface CarFinancing {
  // Enabled flags. Kept at the top level for backward compatibility and quick
  // checks; kept in sync with `methods[*].enabled` on save.
  cash?: boolean;
  tungaTaxi?: boolean;
  tungaIyawe?: boolean;
  withoutBank?: boolean;
  // Legacy Without Bank fields, retained for existing records.
  withoutBankUpfront?: number | null; // upfront amount in RWF
  withoutBankPeriodMonths?: number | null;
  withoutBankMonthlyPayment?: number | null;
  withoutBankRemaining?: number | null;
  withoutBankNotes?: string;
  /** Full per-method requirements configuration. */
  methods?: Partial<Record<FinancingMethod, FinancingMethodConfig>>;
}

export interface Car {
  id: number;
  name: string;
  category: string;
  price: number;
  year: number | null;
  location: string | null;
  range?: string;
  battery?: string;
  badge?: string;
  image?: string;
  gallery?: string[];
  status?: 'available' | 'reserved' | 'sold';
  featured?: boolean;
  fuel?: string;
  transmission?: string;
  body?: string;
  mileage?: string;
  color?: string;
  brand?: string;
  condition?: string;
  description?: string;
  notes?: string;
  notesExtra?: string;
  keywords?: string;
  source_url?: string;
  tempId?: string;
  financing?: CarFinancing;
}

export interface Lead {
  id: number;
  name: string;
  phone: string;
  interest: string;
  at: string;
}

/** One place the admin has scraped: the source URL, what it yielded, and when.
 *  `inStock` is computed on read (cars whose source_url belongs to this host). */
export interface ScrapeSource {
  id: number;
  url: string;
  host: string;
  siteName: string;
  found: number;
  imported: number;
  scans: number;
  lastScanAt: string;
  lastImportAt?: string;
}

export interface SiteSettings {
  heroImage?: string;
  categories: string[];
}