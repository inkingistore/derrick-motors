/**
 * Domain types for the internal dealer / model / vehicle / offer subsystem.
 *
 * These are **internal** records. Nothing here is a public shape, and no public
 * route returns any of them. Kept separate from `src/types.ts` (which holds the
 * public `Car`/`Lead` shapes) so the two cannot be confused at a glance.
 *
 * The identity rule that governs every type below: a normalized key is
 * **advisory**. Two records sharing a key are a reason to review, never a reason
 * to treat them as the same thing (C24-C26).
 */

export const DEALER_STATUSES = ['prospect', 'active', 'inactive'] as const;
export type DealerStatus = (typeof DEALER_STATUSES)[number];

export const MODEL_REVIEW_STATUSES = [
  'DRAFT',
  'NEEDS_DATA',
  'READY',
  'PUBLISHED',
  'WITHDRAWN',
  'ARCHIVED',
] as const;
export type ModelReviewStatus = (typeof MODEL_REVIEW_STATUSES)[number];

/** Publication is a separate axis from review (C32). */
export const PUBLICATION_STATUSES = ['INTERNAL', 'APPROVED', 'PUBLISHED', 'WITHDRAWN'] as const;
export type PublicationStatus = (typeof PUBLICATION_STATUSES)[number];

/** Internal only. NEVER written to `cars.status` (C31). */
export const OPERATIONAL_STATUSES = ['available', 'reserved', 'sold', 'in_transit', 'unknown'] as const;
export type OperationalStatus = (typeof OPERATIONAL_STATUSES)[number];

export const OFFER_STATUSES = [
  'draft',
  'pending_verification',
  'active',
  'unavailable',
  'withdrawn',
  'archived',
] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const OFFER_AVAILABILITY = ['confirmed', 'unconfirmed', 'withdrawn', 'expired', 'unknown'] as const;
export type OfferAvailability = (typeof OFFER_AVAILABILITY)[number];

export const DUPLICATE_SCORES = ['definite', 'probable', 'possible', 'none'] as const;
export type DuplicateScore = (typeof DUPLICATE_SCORES)[number];

export const DUPLICATE_DECISIONS = ['same', 'distinct'] as const;
/** `same` links the records as candidates; it is never a merge. */
export type DuplicateDecision = (typeof DUPLICATE_DECISIONS)[number];

export interface Dealer {
  id: number;
  publicId: string;
  name: string;
  legalName: string | null;
  phone: string | null;
  email: string | null;
  whatsapp: string | null;
  location: string | null;
  city: string | null;
  country: string;
  supportedVehicleTypes: string | null;
  status: DealerStatus;
  notes: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VehicleModel {
  id: number;
  publicId: string;
  make: string;
  model: string;
  variant: string | null;
  trim: string | null;
  modelYear: number | null;
  bodyStyle: string | null;
  powertrainType: string | null;
  canonicalSpecsJson: string | null;
  makeKey: string;
  modelKey: string;
  dedupeKey: string;
  reviewStatus: ModelReviewStatus;
  duplicateOfId: number | null;
  duplicateScore: DuplicateScore | null;
  duplicateDecision: DuplicateDecision | null;
  duplicateDecidedBy: string | null;
  duplicateDecidedAt: string | null;
  publicationStatus: PublicationStatus;
  publishedCarId: number | null;
  listingPriceRwf: number | null;
  approvedBy: string | null;
  approvedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PhysicalVehicle {
  id: number;
  publicId: string;
  internalRef: string;
  modelId: number;
  vin: string | null;
  plate: string | null;
  condition: string | null;
  mileageKm: number | null;
  exteriorColor: string | null;
  interiorColor: string | null;
  location: string | null;
  ownership: string;
  operationalStatus: OperationalStatus;
  /**
   * The `cars.id` of an existing website listing this unit corresponds to, or
   * `null`.
   *
   * A **link**, never a copy: the CRM reads that listing to show what it is, and
   * never creates, edits, publishes or changes the status of it. See Step A in
   * `docs/PHASE1-PLAN.md`.
   */
  carsId: number | null;
  duplicateOfId: number | null;
  duplicateScore: DuplicateScore | null;
  duplicateDecision: DuplicateDecision | null;
  duplicateDecidedBy: string | null;
  duplicateDecidedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DealerOffer {
  id: number;
  publicId: string;
  dealerId: number;
  physicalVehicleId: number;
  /** Whole Rwandan francs (OD-7). NULL means the dealer has not quoted yet. */
  askingPrice: number | null;
  currency: string;
  availability: OfferAvailability;
  sourceUrl: string | null;
  referenceUrl: string | null;
  notes: string | null;
  verifiedAt: string | null;
  verifiedBy: string | null;
  status: OfferStatus;
  supersededById: number | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OfferPhoto {
  id: number;
  offerId: number;
  /**
   * Under the approved OD-4 design (P1) this is a **private** object reference
   * for an offer photo, never a public URL. The column is deliberately opaque
   * here: this repository stores and returns it and makes no assumption about
   * where it points, so the storage design can land later without a schema
   * change. No public URL is ever written to it for a confidential photo.
   */
  url: string;
  attribution: string | null;
  position: number;
  isRepresentative: boolean;
  archivedAt: string | null;
  createdAt: string;
}

/** The subjects `activity_events` can point at (soft reference, no FK). */
export const ACTIVITY_SUBJECTS = [
  'dealer',
  'vehicle_model',
  'physical_vehicle',
  'dealer_offer',
  'offer_photo',
  // The Customer foundation reuses this one append-only log rather than opening
  // a second one. `activity_events.subject_type` is a soft pair, not a foreign
  // key, so extending the vocabulary is additive and needs no schema change.
  'customer',
  'showroom_partnership',
  'customer_referral',
  'broker_application',
  'commission_case',
  'commission_payout',
  'whatsapp_conversation',
  'whatsapp_webhook_event',
  'whatsapp_template',
  'whatsapp_manual_send',
  'whatsapp_outbound_intent',
  'whatsapp_number',
  'whatsapp_label',
  'contract',
  'contract_version',
  'contract_installment',
  'contract_payment',
  'contract_payment_allocation',
  'contract_document',
  'contract_ownership_transfer',
  'contract_commission_link',
] as const;
export type ActivitySubject = (typeof ACTIVITY_SUBJECTS)[number];

/**
 * The action vocabulary (plan §7.3). Extensible, but these are the names the
 * plan commits to, so they live here as constants rather than loose strings.
 */
export const ACTIVITY_ACTIONS = [
  'dealer_created',
  'dealer_updated',
  'dealer_status_changed',
  'vehicle_model_created',
  'vehicle_model_updated',
  'model_duplicate_flagged',
  'model_duplicate_decided',
  'model_approved',
  'model_published',
  'model_updated',
  'model_withdrawn',
  'physical_vehicle_created',
  'physical_vehicle_updated',
  'vehicle_duplicate_flagged',
  'vehicle_duplicate_decided',
  'dealer_offer_created',
  'dealer_offer_updated',
  'offer_price_changed',
  'offer_availability_changed',
  'offer_verified',
  'offer_withdrawn',
  'offer_archived',
  'offer_photo_added',
  'offer_photo_archived',
  'offer_photo_object_removed',
  'offer_photo_publish_copy_failed',
  'representative_selected',
  'representative_photos_set',
  'listing_price_set',
  // Customer foundation. The log stays one table; these are the customer actions.
  'customer_created',
  'customer_updated',
  'customer_status_changed',
  'customer_archived',
  'customer_lead_linked',
  'customer_lead_unlinked',
  'customer_assigned',
  'customer_source_owner_reviewed',
  'customer_original_source_seller_assigned',
  'customer_relationship_owner_changed',
  'customer_showroom_help_owner_decided',
  'followup_task_created',
  'followup_task_status_changed',
  'showroom_partnership_created',
  'showroom_partnership_status_changed',
  'customer_referral_created',
  'customer_referral_status_changed',
  'loan_application_created',
  'loan_status_changed',
  'commission_case_created',
  'commission_referrer_terms_approved',
  'commission_receipt_recorded',
  'commission_payout_approve',
  'commission_payout_mark_paid',
  'human_takeover',
  'ai_resumed',
  'broker_application_submitted',
  'whatsapp_webhook_event_reviewed',
  'whatsapp_outbound_ambiguous',
  'whatsapp_outbound_reconciled',
  'manual_whatsapp_reply_sent',
  'manual_whatsapp_template_sent',
  'whatsapp_templates_synced',
  'manual_whatsapp_send_reviewed',
  'whatsapp_number_verified',
  'whatsapp_number_cloud_api_registered',
  'whatsapp_number_connected',
  'whatsapp_number_token_stored',
  'whatsapp_account_partner_added',
  'whatsapp_account_partner_removed',
  'whatsapp_coexistence_pending',
  'whatsapp_coexistence_active',
  'whatsapp_coexistence_partner_added',
  'whatsapp_coexistence_partner_removed',
  'whatsapp_coexistence_account_offboarded',
  'whatsapp_coexistence_account_reconnected',
  'whatsapp_coexistence_sync_status',
  'whatsapp_global_token_fallback',
  'whatsapp_ai_auto_reply_withheld',
  'whatsapp_label_created',
  'whatsapp_label_updated',
  'whatsapp_label_deleted',
  'manual_whatsapp_media_sent',
  'contract_created',
  'contract_updated',
  'contract_status_changed',
  'contract_submitted_for_approval',
  'contract_approved',
  'contract_rejected',
  'contract_version_created',
  'contract_version_approved',
  'contract_version_superseded',
  'contract_signed_en',
  'contract_signed_rw',
  'contract_activated',
  'contract_fully_paid',
  'contract_ownership_transfer_initiated',
  'contract_ownership_transfer_verified',
  'contract_ownership_transfer_completed',
  'contract_ownership_transfer_cancelled',
  'contract_cancelled',
  'contract_archived',
  'contract_payment_recorded',
  'contract_payment_allocated',
  'contract_payment_allocation_reversed',
  'contract_payment_reversed',
  'contract_installment_waived',
  'contract_document_issued',
  'contract_document_signed',
  'contract_document_archived',
  'contract_commission_linked',
  'contract_commission_unlinked',
  'contract_owner_review_flagged',
] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

export interface ActivityEvent {
  id: number;
  subjectType: ActivitySubject;
  subjectId: number;
  actor: string;
  action: ActivityAction;
  fromState: string | null;
  toState: string | null;
  detailJson: string | null;
  createdAt: string;
}
