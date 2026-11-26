export type ContractStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'signed'
  | 'active'
  | 'fully_paid'
  | 'ownership_transferred'
  | 'cancelled'
  | 'archived';

export type ContractType = 'installment_sale';

export type InstallmentType = 'deposit' | 'installment';

export type InstallmentStatus = 'scheduled' | 'paid' | 'overdue' | 'waived' | 'cancelled';

export type PaymentStatus = 'recorded' | 'partially_allocated' | 'allocated' | 'reversed';

export type AllocationStatus = 'active' | 'reversed';

export type ReversalType = 'full' | 'partial';

export type ReversalStatus = 'recorded' | 'applied';

export type DocumentStatus = 'draft' | 'issued' | 'signed' | 'archived';

export type TransferStatus = 'pending' | 'in_progress' | 'verified' | 'completed' | 'rejected' | 'cancelled';

export type VersionStatus = 'draft' | 'approved' | 'superseded';

export interface Contract {
  id: number;
  publicId: string;
  customerId: number;
  physicalVehicleId: number | null;
  dealerId: number | null;
  loanApplicationId: number | null;
  contractReference: string;
  contractType: ContractType;
  status: ContractStatus;
  languagePrimary: string;
  agreedPriceRwf: number;
  currency: string;
  depositRwf: number;
  termMonths: number | null;
  startDate: string | null;
  endDate: string | null;
  currentVersionId: number | null;
  approvedVersionId: number | null;
  ownerReviewRequired: boolean;
  ownerReviewReason: string | null;
  ownerReviewRaisedAt: string | null;
  createdBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContractVersion {
  id: number;
  publicId: string;
  contractId: number;
  versionNumber: number;
  contentHash: string;
  termsJson: string;
  customRulesJson: string | null;
  languageSet: string;
  createdBy: string;
  createdAt: string;
  approvedBy: string | null;
  approvedAt: string | null;
  status: VersionStatus;
  supersededById: number | null;
}

export interface ContractInstallment {
  id: number;
  publicId: string;
  contractId: number;
  sequence: number;
  installmentType: InstallmentType;
  dueDate: string;
  amountRwf: number;
  status: InstallmentStatus;
  waivedReason: string | null;
  waivedBy: string | null;
  waivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContractPayment {
  id: number;
  publicId: string;
  contractId: number;
  amountRwf: number;
  receivedAt: string;
  paymentReference: string;
  receivedFrom: string | null;
  paymentMethod: string | null;
  evidenceNote: string | null;
  recordedBy: string;
  status: PaymentStatus;
  reversedAt: string | null;
  reversalReason: string | null;
  createdAt: string;
}

export interface ContractAllocation {
  id: number;
  publicId: string;
  contractId: number;
  paymentId: number;
  installmentId: number;
  allocatedAmountRwf: number;
  allocatedBy: string;
  allocatedAt: string;
  status: AllocationStatus;
  reversedAt: string | null;
  reversalReason: string | null;
  reversedBy: string | null;
}

export interface ContractReversal {
  id: number;
  publicId: string;
  contractId: number;
  paymentId: number;
  reversalType: ReversalType;
  amountRwf: number;
  reason: string;
  reversedBy: string;
  reversedAt: string;
  evidenceNote: string | null;
  status: ReversalStatus;
}

export interface ContractDocument {
  id: number;
  publicId: string;
  contractId: number;
  contractVersionId: number;
  language: string;
  documentType: string;
  storageKey: string;
  contentHash: string | null;
  status: DocumentStatus;
  issuedAt: string | null;
  signedAt: string | null;
  signedBy: string | null;
  verifiedBy: string | null;
  verifiedAt: string | null;
  createdBy: string;
  createdAt: string;
}

export interface ContractApprovalEvent {
  id: number;
  publicId: string;
  contractId: number;
  contractVersionId: number | null;
  action: string;
  actor: string;
  occurredAt: string;
  note: string | null;
  detailJson: string | null;
}

export interface ContractOwnershipTransfer {
  id: number;
  publicId: string;
  contractId: number;
  physicalVehicleId: number;
  registeredOwnerType: string;
  registeredOwnerName: string;
  registeredOwnerIdType: string | null;
  registeredOwnerIdNumber: string | null;
  registeredOwnerPhone: string | null;
  registeredOwnerAddress: string | null;
  intendedNewOwnerCustomerId: number | null;
  intendedNewOwnerName: string | null;
  status: TransferStatus;
  initiatedBy: string;
  initiatedAt: string;
  authorizationStorageKey: string | null;
  undertakingStorageKey: string | null;
  evidenceStorageKeys: string | null;
  verifiedBy: string | null;
  verifiedAt: string | null;
  verificationNote: string | null;
  responsiblePerson: string | null;
  completionDate: string | null;
  cancellationReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContractCommissionLink {
  id: number;
  publicId: string;
  contractId: number;
  commissionCaseId: number;
  linkedBy: string;
  linkedAt: string;
  note: string | null;
}

export const CONTRACT_SETTABLE_STATUSES = [
  'pending_approval', 'approved', 'signed', 'active', 'cancelled', 'archived',
] as const;
export type ContractSettableStatus = (typeof CONTRACT_SETTABLE_STATUSES)[number];

export const CONTRACT_STATUSES = [
  'draft', 'pending_approval', 'approved', 'signed', 'active', 'fully_paid',
  'ownership_transferred', 'cancelled', 'archived',
] as const;
