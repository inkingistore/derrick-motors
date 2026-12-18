/**
 * Domain types for the Customer foundation.
 *
 * The owner decision made the Customer the **canonical customer profile**
 * (Option A). These are internal records: nothing here is a public shape, and —
 * like `crm-types.ts` — they are kept in their own file so a public `Car`/`Lead`
 * can never be mistaken for one at a glance.
 *
 * The one rule carried over from the CRM: a normalized key (`nameKey`) is
 * **advisory**. Two customers sharing one are a reason to show a near-duplicate
 * warning on create, never a reason to merge them (C24-C26).
 */

export const CUSTOMER_SOURCES = ['unknown', 'direct', 'website', 'whatsapp', 'walk_in', 'personal_referral', 'existing_customer', 'marketing', 'other'] as const;
export type CustomerSource = (typeof CUSTOMER_SOURCES)[number];

export const CUSTOMER_STATUSES = ['prospect', 'active', 'inactive', 'archived'] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];

/**
 * The lifecycle statuses a caller may *set*.
 *
 * `archived` is excluded on purpose: it is only ever reached through
 * `customers.archive()`, so archiving is always logged with its own action and
 * `archived_at` is always written together with it.
 */
export const CUSTOMER_SETTABLE_STATUSES = ['prospect', 'active', 'inactive'] as const;
export type CustomerSettableStatus = (typeof CUSTOMER_SETTABLE_STATUSES)[number];

export interface Customer {
  id: number;
  publicId: string;
  name: string;
  phone: string | null;
  email: string | null;
  whatsapp: string | null;
  location: string | null;
  city: string | null;
  country: string;
  company: string | null;
  sourceType: CustomerSource;
  sourceReviewStatus: 'pending' | 'approved' | 'rejected';
  sourceApprovedBy: string | null;
  sourceApprovedAt: string | null;
  showroomHelpRequired: boolean;
  showroomHelpApprovedBy: string | null;
  showroomHelpApprovedAt: string | null;
  sourceName: string | null;
  referrerName: string | null;
  referrerPhone: string | null;
  /** Immutable original source seller. NULL means unattributed, never inferred. */
  originalSourceSellerEmployeeId: number | null;
  /** Operational follow-up owner only; never changes source or commission. */
  currentRelationshipOwnerEmployeeId: number | null;
  vehicleInterest: string | null;
  budgetMin: number | null;
  budgetMax: number | null;
  status: CustomerStatus;
  notes: string | null;
  /** Normalized name used only to *suggest* near-duplicates. Never a constraint. */
  nameKey: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * One link between a Customer and an original Lead.
 *
 * `leadId` is a **soft reference** into the JSON-document `leads` store: there is
 * no relational row to point at, and no foreign key on purpose. The repository
 * checks the id against the live leads store at link time; a lead removed later
 * leaves the join row readable (the link is history, not a live lookup).
 */
export interface CustomerLeadLink {
  id: number;
  customerId: number;
  leadId: number;
  linkedAt: string;
  linkedBy: string;
}
