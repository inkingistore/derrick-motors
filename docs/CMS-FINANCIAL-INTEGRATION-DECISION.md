# Contract Management System — Financial Integration Decision Document (Final Revision)

**Task:** Pre-CMS-003 final financial semantics & architecture revision
**Status:** No DDL created. No migrations executed. No production data modified. No source files modified in this revision pass. (Prior CMS-003/004 implementation will be reconciled to these corrections in the next pass after owner approval.)
**Baseline:** 837/837 tests passing.
**First-release contract type (owner-approved):** Derrick Motors customer installment-sale agreement. A third party may remain the registered vehicle owner pending transfer. No other contract types in Phase 1.

**Owner-approved defaults for unresolved Phase 1 business rules:**
- Globally unique sequential contract references.
- Monthly installments; rounding difference absorbed by the final installment.
- Excess payments held as unallocated customer credit.
- Owner approval required for refunds.
- No commission allocation feature in Phase 1.
- Registered owner stored as a separate legal party with written authorization.
- Amendments require a new version and reapproval.
- WhatsApp notifications deferred until core functionality is stable.

---

## 1. Financial source of truth

No general cash/bank transaction ledger exists in the codebase (no `transactions`, `ledger`, `bank_accounts` tables). The only financial tables are `commission_cases`, `commission_receipts`, `commission_payouts`, `loan_applications`, `loan_documents`.

| Concern | Source of truth | Scope |
|---|---|---|
| Buyer installment obligation & payments | New contract layer (`contracts`, `contract_installments`, `contract_payments`, `contract_payment_allocations`) | One customer + one vehicle sale agreement |
| Derrick's commission receivable | `commission_cases` + `commission_receipts` | Commission only |
| Commission payouts | `commission_payouts` | Derived from commission receipts |
| Bank financing | `loan_applications` + `loan_documents` | Bank approval/disbursement, not a sale |

Decision: contract payments do **not** duplicate `commission_receipts`. They are separate ledgers. Contract payments create their own records because no general ledger exists. A contract may optionally link to a `commission_case` via `contract_commission_links` (traceability only, never a payment source, never auto-creates receipts). If a general ledger is introduced later, `contract_payments` should reference it by external transaction id rather than duplicate data.

---

## 2. Business semantics of `commission_cases` / `commission_receipts` (summary)

- `commission_case` = Derrick's commission receivable for one (customer, vehicle-description) sale. Status driven by receipts vs `expected_commission_rwf`. No installment schedule, no refunds, no multi-vehicle/customer.
- `commission_receipts` = actual commission payments received by Derrick, split to partner/referrer payouts. Overpayment prevented; no reversal/refund.
- A commission case cannot represent a buyer installment obligation. Linking must be advisory only.

---

## 3. Final entity relationship diagram

```
customers (1) ──< contracts (N)
physical_vehicles (1) ──< contracts (N)        [physical_vehicle_id nullable]
dealers (1) ──< contracts (N)                 [dealer_id nullable]
loan_applications (1) ──< contracts (N)       [loan_application_id nullable]

contracts (1) ──< contract_versions (N)       [version history; approved versions immutable]
contracts (1) ──< contract_installments (N)
contracts (1) ──< contract_payments (N)
contracts (1) ──< contract_payment_allocations (N)   [payment↔installment M:N]
contracts (1) ──< contract_documents (N)            [en/rw copies; version-pinned]
contracts (1) ──< contract_approval_history (N)
contracts (1) ──< contract_ownership_transfers (N)
contracts (1) ──< contract_payment_reversals (N)     [via contract_payments]
contracts (M) ──< contract_commission_links >── (N) commission_cases

activity_events (soft subject): contract, contract_version, contract_installment,
  contract_payment, contract_payment_allocation, contract_document,
  contract_ownership_transfer, contract_commission_link.

commission_* tables: UNCHANGED. No FK to contracts. Linkage only via join table.
cars / leads: UNCHANGED (JSON-doc tables; soft references only).
```

---

## 4. Schema definitions (DDL not created)

### 4.0 `contract_sequences`
```
name TEXT PRIMARY KEY
next_value INTEGER NOT NULL DEFAULT 1
```
Seed: `INSERT INTO contract_sequences (name, next_value) VALUES ('contract', 1)` (idempotent).
Concurrency: transaction with row lock (SQLite serializes; Postgres uses `FOR UPDATE`). No engine-specific DDL.

### 4.1 `contracts`
```
id INTEGER PK
public_id TEXT NOT NULL UNIQUE
customer_id INTEGER NOT NULL          -- FK customers(id) ON DELETE RESTRICT
physical_vehicle_id INTEGER           -- FK physical_vehicles(id) ON DELETE RESTRICT, nullable
dealer_id INTEGER                    -- FK dealers(id) ON DELETE RESTRICT, nullable
loan_application_id INTEGER          -- FK loan_applications(id) ON DELETE RESTRICT, nullable
contract_reference TEXT NOT NULL UNIQUE   -- global sequential (e.g. CTR-YYYY-NNNNNN)
contract_type TEXT NOT NULL DEFAULT 'installment_sale'
status TEXT NOT NULL DEFAULT 'draft'
language_primary TEXT NOT NULL DEFAULT 'en'
agreed_price_rwf INTEGER NOT NULL
currency TEXT NOT NULL DEFAULT 'RWF'
deposit_rwf INTEGER NOT NULL DEFAULT 0
term_months INTEGER
start_date TEXT
end_date TEXT
current_version_id INTEGER            -- SOFT REF (no FK) -> contract_versions.id
approved_version_id INTEGER           -- SOFT REF (no FK) -> contract_versions.id
owner_review_required INTEGER NOT NULL DEFAULT 0
owner_review_reason TEXT
owner_review_raised_at TEXT
created_by TEXT NOT NULL
approved_by TEXT
approved_at TEXT
archived_at TEXT
created_at TEXT NOT NULL DEFAULT (datetime('now'))
updated_at TEXT NOT NULL DEFAULT (datetime('now'))
```
Additional: partial unique index `ux_contracts_active_vehicle ON contracts (physical_vehicle_id) WHERE status IN ('pending_approval','approved','signed','active','fully_paid') AND physical_vehicle_id IS NOT NULL` prevents multiple submitted/active contracts for the same physical vehicle. Multiple draft contracts may reference the same vehicle (draft association is informational). Cancelled, archived, and ownership-transferred contracts do not block a new contract.

### 4.2 `contract_versions`
```
id INTEGER PK
public_id TEXT NOT NULL UNIQUE
contract_id INTEGER NOT NULL          -- FK contracts(id) ON DELETE RESTRICT
version_number INTEGER NOT NULL
content_hash TEXT NOT NULL
terms_json TEXT NOT NULL
custom_rules_json TEXT
language_set TEXT NOT NULL DEFAULT 'en+rw'
created_by TEXT NOT NULL
created_at TEXT NOT NULL DEFAULT (datetime('now'))
approved_by TEXT
approved_at TEXT
status TEXT NOT NULL DEFAULT 'draft'  -- draft|approved|superseded
superseded_by_id INTEGER             -- FK contract_versions(id) ON DELETE RESTRICT, nullable
```
Unique: `(contract_id, version_number)`.

### 4.3 `contract_installments`
No stored paid amount. Balance computed from allocations.
```
id INTEGER PK
public_id TEXT NOT NULL UNIQUE
contract_id INTEGER NOT NULL          -- FK contracts(id) ON DELETE RESTRICT
sequence INTEGER NOT NULL
installment_type TEXT NOT NULL DEFAULT 'monthly'   -- allowed: 'deposit' | 'monthly' | 'final'
due_date TEXT NOT NULL
amount_rwf INTEGER NOT NULL
status TEXT NOT NULL DEFAULT 'scheduled'  -- scheduled|paid|overdue|waived|cancelled
waived_reason TEXT
waived_by TEXT
waived_at TEXT
created_at TEXT NOT NULL DEFAULT (datetime('now'))
updated_at TEXT NOT NULL DEFAULT (datetime('now'))
```
Unique: `(contract_id, sequence)`.
Validation: if `installment_type = 'deposit'`, `amount_rwf` must equal `contracts.deposit_rwf`. The deposit has its own due date and allocation. If `deposit_rwf = 0`, no deposit installment is created. All installments must have positive amounts. All original scheduled installments reconcile to `agreed_price_rwf`.
### 4.4 `contract_payments`
Original evidence preserved; never deleted or silently modified.
```
id INTEGER PK
public_id TEXT NOT NULL UNIQUE
contract_id INTEGER NOT NULL          -- FK contracts(id) ON DELETE RESTRICT
amount_rwf INTEGER NOT NULL
received_at TEXT NOT NULL
payment_reference TEXT NOT NULL
received_from TEXT
payment_method TEXT
evidence_note TEXT
recorded_by TEXT NOT NULL
status TEXT NOT NULL DEFAULT 'recorded'  -- recorded|partially_allocated|allocated|reversed
reversed_at TEXT
reversal_reason TEXT
created_at TEXT NOT NULL DEFAULT (datetime('now'))
```
Unique: `(contract_id, payment_reference)`.

### 4.5 `contract_payment_allocations`
Authoritative M:N allocation record.
```
id INTEGER PK
public_id TEXT NOT NULL UNIQUE
contract_id INTEGER NOT NULL          -- FK contracts(id) ON DELETE RESTRICT
payment_id INTEGER NOT NULL          -- FK contract_payments(id) ON DELETE RESTRICT
installment_id INTEGER NOT NULL      -- FK contract_installments(id) ON DELETE RESTRICT
allocated_amount_rwf INTEGER NOT NULL
allocated_by TEXT NOT NULL
allocated_at TEXT NOT NULL DEFAULT (datetime('now'))
status TEXT NOT NULL DEFAULT 'active'  -- active|reversed
reversed_at TEXT
reversal_reason TEXT
reversed_by TEXT
```
Uniqueness: partial unique index `ux_cpa_active_pair ON contract_payment_allocations (payment_id, installment_id) WHERE status = 'active'` (only one active allocation per pair; reversed rows retained). Constraint: `allocated_amount_rwf > 0`. Append-only: to adjust, reverse the active row (status → 'reversed') and insert a new active row. No hard delete.

### 4.6 `contract_payment_reversals`
```
id INTEGER PK
public_id TEXT NOT NULL UNIQUE
contract_id INTEGER NOT NULL          -- FK contracts(id) ON DELETE RESTRICT
payment_id INTEGER NOT NULL          -- FK contract_payments(id) ON DELETE RESTRICT
reversal_type TEXT NOT NULL          -- full|partial
amount_rwf INTEGER NOT NULL
reason TEXT NOT NULL
idempotency_key TEXT NOT NULL       -- client-supplied idempotency key (required)
external_reference TEXT             -- unique external refund reference (optional)
requested_by TEXT NOT NULL
requested_at TEXT NOT NULL DEFAULT (datetime('now'))
approval_status TEXT NOT NULL DEFAULT 'pending'  -- pending|approved|rejected
approved_by TEXT
approved_at TEXT
rejection_reason TEXT
applied_by TEXT
applied_at TEXT
evidence_note TEXT
status TEXT NOT NULL DEFAULT 'recorded'  -- recorded|applied
```
Unique: `ux_cpr_idempotency ON contract_payment_reversals (idempotency_key)` (required; missing key is rejected) and `ux_cpr_external_ref ON contract_payment_reversals (external_reference) WHERE external_reference IS NOT NULL`. Duplicate submissions with the same key/reference return the existing reversal instead of creating a new one. Concurrent requests using the same key cannot apply the reversal twice (transactional application check + DB uniqueness). Owner approval still required before application. Cumulative applied reversals cannot exceed effective payment funds.

Idempotency payload conflict behavior:
- Same key + same logical request payload: return the existing reversal without applying it again.
- Same key + different payload (including payment_id, amount_rwf, or reason): return HTTP 409 idempotency conflict.
- Never mutate the original reversal to match the new payload.
- Never create a second reversal for the same key.
- Concurrent duplicate requests must resolve to the same existing reversal.
- If payload comparison requires a stored request fingerprint/hash, store a `request_fingerprint TEXT` on the reversal (SHA-256 over canonical payload) and compare on retry.
Lifecycle: request → owner approval (approved/rejected) → apply (only if approved). Only an approved reversal may be applied. Rejection requires `rejection_reason`.

### 4.7 `contract_documents`
```
id INTEGER PK
public_id TEXT NOT NULL UNIQUE
contract_id INTEGER NOT NULL          -- FK contracts(id) ON DELETE RESTRICT
contract_version_id INTEGER NOT NULL  -- FK contract_versions(id) ON DELETE RESTRICT
language TEXT NOT NULL               -- 'en' | 'rw'
document_type TEXT NOT NULL           -- 'contract'|'amendment'|'receipt'|'authorization'|'undertaking'
storage_key TEXT NOT NULL            -- private bucket-relative
content_hash TEXT NOT NULL           -- SHA-256 of document content, generated at creation/issue
status TEXT NOT NULL DEFAULT 'draft'  -- draft|issued|signed|archived
issued_at TEXT
signed_at TEXT
signed_by TEXT
verified_by TEXT
verified_at TEXT
revision_number INTEGER NOT NULL DEFAULT 1
supersedes_id INTEGER REFERENCES contract_documents(id)
is_current INTEGER NOT NULL DEFAULT 0
created_by TEXT NOT NULL
created_at TEXT NOT NULL DEFAULT (datetime('now'))
```
Unique: partial unique index `ux_contract_documents_current ON contract_documents (contract_id, contract_version_id, language, document_type) WHERE is_current = 1` (only one current revision per type). Historical revisions (including signed ones) are retained with `is_current = 0`. Signed document content (storage_key, content_hash, contract_version_id, language) is immutable; only the `is_current` pointer may change. New revisions are created as new rows with `is_current = 0` then promoted to current on signing/issue. Duplicate current copies are rejected.

Hash algorithm and verification:
- Algorithm: SHA-256 over the exact stored document bytes only. Metadata is not mixed into the content hash.
- Verification on retrieval: recompute SHA-256 over retrieved bytes and compare to `content_hash`. Mismatch raises an integrity failure, locks the document for owner review, and is logged.
- Signed content and its hash remain immutable.

### 4.8 `contract_approval_history`
```
id INTEGER PK
public_id TEXT NOT NULL UNIQUE
contract_id INTEGER NOT NULL          -- FK contracts(id) ON DELETE RESTRICT
contract_version_id INTEGER           -- FK contract_versions(id) ON DELETE RESTRICT, nullable
action TEXT NOT NULL
actor TEXT NOT NULL
occurred_at TEXT NOT NULL DEFAULT (datetime('now'))
note TEXT
detail_json TEXT
```

### 4.9 `contract_ownership_transfers`
Registered owner is a separate legal party (not assumed to be a CRM customer).
```
id INTEGER PK
public_id TEXT NOT NULL UNIQUE
contract_id INTEGER NOT NULL          -- FK contracts(id) ON DELETE RESTRICT
physical_vehicle_id INTEGER NOT NULL  -- FK physical_vehicles(id) ON DELETE RESTRICT
registered_owner_type TEXT NOT NULL   -- 'individual'|'company'
registered_owner_name TEXT NOT NULL
registered_owner_id_type TEXT         -- 'national_id'|'passport'|'company_reg'|...
registered_owner_id_number TEXT
registered_owner_phone TEXT
registered_owner_address TEXT
intended_new_owner_customer_id INTEGER  -- FK customers(id) ON DELETE RESTRICT, nullable
intended_new_owner_name TEXT            -- free text if not a CRM customer
status TEXT NOT NULL DEFAULT 'pending'  -- pending|in_progress|verified|completed|rejected|cancelled
initiated_by TEXT NOT NULL
initiated_at TEXT NOT NULL DEFAULT (datetime('now'))
authorization_storage_key TEXT          -- private: written authorization
undertaking_storage_key TEXT           -- private: transfer undertaking
evidence_storage_keys TEXT             -- JSON array of private storage keys
verified_by TEXT
verified_at TEXT
verification_note TEXT
responsible_person TEXT
completion_date TEXT
cancellation_reason TEXT
created_at TEXT NOT NULL DEFAULT (datetime('now'))
updated_at TEXT NOT NULL DEFAULT (datetime('now'))
```

### 4.10 `contract_commission_links`
```
id INTEGER PK
public_id TEXT NOT NULL UNIQUE
contract_id INTEGER NOT NULL          -- FK contracts(id) ON DELETE RESTRICT
commission_case_id INTEGER NOT NULL   -- FK commission_cases(id) ON DELETE RESTRICT
linked_by TEXT NOT NULL
linked_at TEXT NOT NULL DEFAULT (datetime('now'))
note TEXT
```
Unique: `(contract_id, commission_case_id)`.

---

## 5. Circular version reference resolution

**Problem:** `contracts.current_version_id`/`approved_version_id` → `contract_versions.id`, and `contract_versions.contract_id` → `contracts.id`. A hard FK on both sides creates a circular dependency that cannot be created in a single `CREATE TABLE` pass on either engine without deferred constraints.

**Resolution (compatible with existing `engineSql` mechanism):** Follow the codebase's established soft-reference pattern (used by `physical_vehicles.cars_id`, `customer_leads.lead_id`, `activity_events.subject_id`):
- `contract_versions.contract_id` is a **hard FK** (RESTRICT) — the version belongs to the contract.
- `contracts.current_version_id` and `contracts.approved_version_id` are **soft references** (no FK), validated in application code and supported by indexes (`idx_contracts_current_version`, `idx_contracts_approved_version`).
- This breaks the cycle entirely, requires no `ALTER TABLE`, no deferred constraints, and works identically on SQLite and PostgreSQL under `engineSql()`.
- Application-level validation ensures the referenced version exists and belongs to the same contract before assignment.

---

## 6. Payment status transitions

`contract_payments.status`:
| From | To | Guard |
|---|---|---|
| recorded | partially_allocated | at least one active allocation, not fully allocated |
| recorded | allocated | sum(active allocations) == effective payment amount |
| partially_allocated | allocated | sum(active allocations) == effective payment amount |
| partially_allocated | recorded | all active allocations reversed and payment not fully reversed |
| recorded/partially_allocated/allocated | reversed | payment fully reversed |
| allocated/partially_allocated | partially_allocated | an allocation reversed and active allocations remain (unless remaining allocations == effective payment amount, then allocated) |

Reversal does not delete the payment row. Status is recomputed from effective payment funds and active allocations:
- effective payment amount = `amount_rwf - SUM(approved+applied reversal amounts)`.
- If fully reversed → `reversed`.
- If active allocations == 0 and not fully reversed → `recorded`.
- If 0 < active allocations < effective payment amount → `partially_allocated`.
- If active allocations == effective payment amount → `allocated`.

---

## 7. Reversal status transitions

`contract_payment_allocations.status`:
| From | To | Guard |
|---|---|---|
| active | reversed | reversal operation; sets reversed_at/by/reason |

`contract_payment_reversals.status`:
| From | To | Guard |
|---|---|---|
| recorded | applied | reversal successfully applied to allocations |

### 7.1 Partial reversal reconciliation (atomic)
1. Begin transaction; lock payment + affected installments (`FOR UPDATE`).
2. Validate:
   - Total reversal amount must be positive and must not exceed the payment's effective funds.
   - The amount assigned to allocation reversal must not exceed active allocations.
   - The amount assigned to unallocated credit must not exceed available unallocated credit.
   - The sum of both portions must equal the requested reversal amount.
   - Support allocation-only, unallocated-only, and combined reversals.
3. Create `contract_payment_reversals` row (status `recorded`).
4. Apply allocation adjustments:
   - For each specified allocation, reverse up to its active amount.
   - If partial allocation reversal: mark original allocation `reversed` and insert a new allocation with the remainder (so history is preserved).
   - Validate after adjustment: `SUM(active allocations for payment) ≤ effective payment amount` and `SUM(active allocations for installment) ≤ installment.amount`.
5. Recompute payment status (`recorded`/`partially_allocated`/`allocated`/`reversed`).
6. Recompute affected installment balances/statuses.
7. Mark reversal `applied`.
8. Commit. Log activity.
All steps in one transaction; any validation failure rolls back entirely.

---

## 7a. Reversal against allocated and unallocated funds

A reversal of amount X against a payment reduces funds in this priority:
1. Active allocations (reversed first, in reverse chronological order, or per explicit allocation_ids).
2. Unallocated customer credit (the remaining effective payment not allocated).

Rules:
- Total X must not exceed the payment's effective funds.
- The portion reversed from allocations must not exceed active allocations.
- Any remaining portion must not exceed unallocated credit.
- The operation must remain atomic.
- A reversal may combine allocated and unallocated funds.
- Preserve the original allocation rows and reversal history.

Examples:
- Reversal entirely against allocations: payment 100, allocated 100, unallocated 0, reversal 60 → reverse 60 from allocations; remaining allocation 40.
- Reversal entirely against unallocated credit: payment 100, allocated 40, unallocated 60, reversal 50 → reverse 0 allocations, reduce unallocated credit to 10.
- Reversal combining both: payment 100, allocated 40, unallocated 60, reversal 70 → reverse 40 from allocations + 30 from unallocated credit.
- Rejection: payment 100, reversal 120 → rejected (exceeds effective funds).

## 8. fully_paid computed state (owner requirement 4)

`fully_paid` is never manually set. It is computed after every payment, allocation, reversal, waiver, or schedule change.

Definitions:
- `required_total` = `SUM(amount_rwf)` of installments where `status NOT IN ('cancelled','waived')`.
- `waived_total` = `SUM(amount_rwf)` of installments where `status = 'waived'`.
- `effective_payment_amount(p)` = `MAX(0, amount_rwf - COALESCE(SUM(r.amount_rwf) for r in contract_payment_reversals where r.payment_id = p.id AND r.approval_status = 'approved' AND r.status = 'applied', 0))`. This formula is independent of payment status. Payment status is never an input.
- Pending or rejected reversals (approval_status != 'approved' or status != 'applied') must NOT reduce effective payment.
- `effective_collected` = `SUM(effective_payment_amount(p) for all payments p of the contract)`.
- Payment status is derived from effective payment amount and active allocations:
  - Effective amount = 0 → `reversed`.
  - Effective amount > 0 and active allocations = 0 → `recorded`.
  - Active allocations > 0 but < effective amount → `partially_allocated`.
  - Active allocations = effective amount → `allocated`.
- `installment_balance(i)` = `installment.amount_rwf - SUM(allocated_amount_rwf for active allocations where installment_id = i)`.
- Reconciliation invariant: `required_total + waived_total == agreed_price_rwf` (deposit included). Validated on schedule creation/amendment.
- Unallocated credit = `effective_collected - SUM(active allocations)` (non-negative; held as customer credit).

fully_paid condition (all must hold):
1. `effective_collected >= required_total`.
2. Every non-cancelled, non-waived installment has `installment_balance <= 0`.
3. No installment is in `overdue` status (or grace period expired).
4. Unallocated credit (excess) does not by itself satisfy condition 2; allocations must cover installments. (Excess is held as unallocated customer credit.)

If conditions no longer hold (e.g., reversal), status reverts from `fully_paid` to `active` with a `contract_approval_history` entry. Waived installments reduce `required_total` but require `waived_reason`, `waived_by`, `waived_at` and owner approval.

**Ownership transfer after financial reversal (legal vs financial separation):**
- A completed ownership transfer is a legal event. A later payment reversal must NEVER silently revert `ownership_transferred` to `active` or delete/modify the transfer record.
- Transfer history is preserved permanently (no deletion, no status reversion).
- When a reversal occurs on a contract with a completed transfer, an explicit financial exception is raised:
  - Stored on `contracts.owner_review_required = 1`, `owner_review_reason = 'Reversal after completed ownership transfer: <reason>'`, `owner_review_raised_at = now`.
  - A `contract_approval_history` entry with action `financial_exception_after_transfer` is appended.
  - The contract status remains `ownership_transferred`.
- Resolution: only an owner may clear the flag after review (set `owner_review_required = 0`, append resolution note). The transfer record itself is never modified by this process.
- Owner-review fields are separate from lifecycle status: `owner_review_required` is a financial-exception flag, not a contract status. A contract can be `ownership_transferred` AND have `owner_review_required = 1` simultaneously.

**Effective collection test cases:**
- Full reversal: payment 100, reversal 100 (approved+applied) → effective_payment = 0; payment status 'reversed'.
- Partial reversal: payment 100, reversal 30 (approved+applied) → effective_payment = 70.
- Multiple reversals: payment 100, reversals 20 + 30 (both approved+applied) → effective_payment = 50.
- Pending reversal: reversal approval_status='pending' → does not reduce effective_payment.
- Rejected reversal: approval_status='rejected' → does not reduce effective_payment.
- Approved but not applied: approval_status='approved', status='recorded' → does not reduce effective_payment.
- Partially applied: reversal 30 of 100 applied, 70 pending → effective_payment = 70.
- Fully applied: all reversals applied → effective_payment = 0.
- Unallocated payment: payment 100, no allocations → effective_payment = 100, unallocated credit = 100; does not by itself make installments paid.

---

## 8a. Contract status precedence (recomputeContractStatus)

Unambiguous order (detect transfer exception BEFORE any terminal-status early return):

1. Detect whether a completed ownership transfer exists for this contract.
2. If a reversal occurred AND a completed transfer exists:
   - Preserve `ownership_transferred` (do not revert).
   - Set `owner_review_required = 1`, `owner_review_reason`, `owner_review_raised_at = now`.
   - Append `financial_exception_after_transfer` to `contract_approval_history`.
   - Return (no status change).
3. If `status` is `ownership_transferred`, `cancelled`, or `archived`: return unchanged (terminal/legal).
4. If `status = 'fully_paid'` and a reversal occurred BEFORE any completed transfer: revert to `'active'` with history entry.
5. If `status = 'active'` and all fully_paid conditions hold: transition to `'fully_paid'`.
6. `owner_review_required` is a financial-exception flag, independent of lifecycle status. A contract can be `ownership_transferred` AND have `owner_review_required = 1`.

Transition/regression tests: reversal before transfer reverts fully_paid→active; reversal after transfer preserves ownership_transferred and flags review; owner-review flag does not alter status.

## 9. Installment schedule reconciliation (owner requirement 7, deposit as first installment)

- The deposit is represented **explicitly as the first installment** (`installment_type = 'deposit'`) with its own due date and allocation. It is NOT excluded from the schedule.
- Example: 30,000,000 RWF contract with 10,000,000 RWF deposit → schedule: 10,000,000 deposit installment + 20,000,000 in monthly installments = 30,000,000 total.
- Zero-deposit behavior: if `deposit_rwf = 0`, do NOT create a zero-value deposit installment. All actual installments must have positive amounts. The complete schedule must still reconcile exactly to `agreed_price_rwf`.
- `SUM(amount_rwf of all non-cancelled installments) == agreed_price_rwf`.
- Waived installments reduce the required total but reconciliation is validated at creation before waivers.
- Monthly installments: equal amounts; the final installment absorbs the rounding difference so the sum matches `agreed_price_rwf` exactly.
- Validation on creation and amendment: if sum ≠ `agreed_price_rwf`, reject with 400 (`reconciliation` error).
- Unallocated credit does not alter the schedule.
- Amendments that change `agreed_price_rwf` or `deposit_rwf` require a new version + reapproval and a reconciled new schedule (old installments cancelled, new ones created) — never edit signed schedule in place.

---

## 9a. Concurrency-safe contract reference generation (CTR-YYYY-NNNNNN)

- Uses `contract_sequences` table with a single row `name='contract'`, `next_value`.
- Generation is performed inside a transaction:
  - SQLite: the transaction serializes writes; `SELECT next_value` then `UPDATE ... SET next_value = next_value + 1`.
  - PostgreSQL: `SELECT next_value FROM contract_sequences WHERE name='contract' FOR UPDATE` then update.
- Format: `CTR-{year}-{seq:06d}` using the current year and the consumed sequence number.
- The unique constraint on `contracts.contract_reference` provides a final guard against duplicates.
- Compatible with both engines via the existing `sql.tx` + lockClause pattern (no engine-specific DDL). No production sequence reserved until the transaction commits.

## 9b. Lifecycle validation: physical vehicle requirement

- `physical_vehicle_id` may be NULL during `draft` (vehicle not yet assigned).
- Submission (`draft -> pending_approval`), approval, signing, and activation all require `physical_vehicle_id IS NOT NULL`. If missing, the transition is rejected with 400.
- This prevents a contract from advancing without a concrete vehicle while allowing early drafting.

## 9c. Unused draft contract handling

- Draft contracts that remain unsubmitted for a configurable period (default 30 days) are flagged `owner_review_required` or auto-archived by an owner-approved scheduled job.
- Vehicle association (`physical_vehicle_id`) and vehicle reservation/locking are separate:
  - `physical_vehicle_id` is informational during draft and may be set/cleared freely.
  - No automatic vehicle reservation or lock occurs on draft creation or on setting `physical_vehicle_id`.
  - Archiving a draft does NOT automatically clear `physical_vehicle_id` unless a specific business requirement demands it; by default the association is retained for audit (vehicle remains referenceable).
  - If reservation/locking is implemented, it is a separate explicit action with its own expiry; draft expiration affects reservation only if reservation was explicitly created, and releases the lock without deleting the association.
- Archive is the only removal path; hard deletion is not permitted.

## 10. Registered owner as separate legal party (owner requirement 5)

- `registered_owner_*` fields on `contract_ownership_transfers` capture the current registered owner as a free-text legal party (individual or company), with ID type/number, phone, address. No assumption that the registered owner is a CRM customer.
- Intended new owner may be a CRM customer (`intended_new_owner_customer_id`) or free text (`intended_new_owner_name`).
- Written authorization and transfer undertaking are stored as private documents (`authorization_storage_key`, `undertaking_storage_key`, `evidence_storage_keys` — private bucket, signed URLs only).
- Transfer completion requires owner approval and a completed transfer record; not automatic on payment.

---

## 10a. Access restrictions, masking and audit for registered-owner identity

- Full registered-owner identity (ID number, phone, address, authorization/undertaking/evidence storage keys) is visible only after a backend-enforced **owner-specific authorization check** using the application's actual owner identity/role mechanism (not merely `session.isAdmin`). If the exact existing owner identity mechanism has not been verified, this is a discovery requirement; do not invent a role or field.
- Generic admin or employee access must not expose full registered-owner identity or private evidence storage keys.
- Employee sessions with `contracts.read` see masked values (name only + transfer status); sensitive fields are null/redacted in API responses.
- All access to unmasked identity data is logged as an activity event (`contract_ownership_transfer` subject, action `identity_viewed`) with actor and timestamp.
- Transfer evidence documents are private storage objects; access only via short-lived signed URLs after authorization.
- No public URL is ever generated for identity documents.

## 11. Amendment handling (owner requirement 6)

- Approved contract content is preserved in `contract_versions`. `contracts.approved_version_id` points to the approved version (soft ref).
- Changing terms after approval requires a new `contract_versions` row (status `draft`), created from the approved version, with reapproval (owner-only) before it becomes approved.
- Changes to a signed agreement require a formal amendment: new version + new `contract_documents` (en + rw) pinned to the new version + required signatures. Never overwrite or mutate signed documents' `storage_key` or `contract_version_id`.
- Old version marked `superseded` (via `superseded_by_id`) only after new version is approved+signed.
- `contract_approval_history` records every amendment submission/approval/signature.

---

## 12. FK deletion policy review (owner requirement 8)

All financial/legal records use **RESTRICT** (no cascading hard-delete). Archival (`archived_at`) is the normal removal. Hard delete is admin-only and blocked if children exist.

| FK | Policy |
|---|---|
| contracts.customer_id → customers | RESTRICT |
| contracts.physical_vehicle_id → physical_vehicles | RESTRICT |
| contracts.dealer_id → dealers | RESTRICT |
| contracts.loan_application_id → loan_applications | RESTRICT |
| contract_versions.contract_id → contracts | RESTRICT |
| contract_versions.superseded_by_id → contract_versions | RESTRICT |
| contract_installments.contract_id → contracts | RESTRICT |
| contract_payments.contract_id → contracts | RESTRICT |
| contract_payment_allocations.contract_id → contracts | RESTRICT |
| contract_payment_allocations.payment_id → contract_payments | RESTRICT |
| contract_payment_allocations.installment_id → contract_installments | RESTRICT |
| contract_documents.contract_id → contracts | RESTRICT |
| contract_documents.contract_version_id → contract_versions | RESTRICT |
| contract_approval_history.contract_id → contracts | RESTRICT |
| contract_approval_history.contract_version_id → contract_versions | RESTRICT |
| contract_ownership_transfers.contract_id → contracts | RESTRICT |
| contract_ownership_transfers.physical_vehicle_id → physical_vehicles | RESTRICT |
| contract_ownership_transfers.intended_new_owner_customer_id → customers | RESTRICT |
| contract_commission_links.contract_id → contracts | RESTRICT |
| contract_commission_links.commission_case_id → commission_cases | RESTRICT |
| contract_payment_reversals.contract_id → contracts | RESTRICT |
| contract_payment_reversals.payment_id → contract_payments | RESTRICT |

No CASCADE anywhere in the contract schema. This ensures contracts with payments, signed documents, approval history, or ownership transfers cannot be hard-deleted through cascading.

---

## 13. Indexes and uniqueness (reviewed)

Uniqueness (as in §4): public_id (all tables), contract_reference, (contract_id, version_number), (contract_id, sequence), (contract_id, payment_reference), partial (payment_id, installment_id) WHERE status='active', ux_contract_documents_current (contract_id, contract_version_id, language, document_type) WHERE is_current = 1, (contract_id, commission_case_id), ux_contracts_active_vehicle (physical_vehicle_id) WHERE status IN ('pending_approval','approved','signed','active','fully_paid') AND physical_vehicle_id IS NOT NULL.

Indexes (as in §4 plus):
- `idx_contracts_customer`, `idx_contracts_customer_status`
- `idx_contracts_vehicle`, `idx_contracts_vehicle_status`
- `idx_contracts_status`, `idx_contracts_reference`
- `idx_contracts_current_version`, `idx_contracts_approved_version`
- `idx_contract_versions_contract`, `idx_contract_versions_status`
- `idx_contract_installments_contract`, `idx_contract_installments_contract_due`, `idx_contract_installments_status`
- `idx_contract_payments_contract`, `idx_contract_payments_contract_received`, `idx_contract_payments_reference`, `idx_contract_payments_status`
- `idx_cpa_contract`, `idx_cpa_payment`, `idx_cpa_installment`, `idx_cpa_status`
- `idx_contract_documents_contract`, `idx_contract_documents_version`, `idx_contract_documents_language`
- `idx_cah_contract`, `idx_cah_action`, `idx_cah_occurred`
- `idx_cot_contract`, `idx_cot_vehicle`, `idx_cot_status`
- `idx_cpr_contract`, `idx_cpr_payment`
- `idx_cc_links_contract`, `idx_cc_links_case`

---

## 14. Transition diagrams (text)

### Contract status
```
draft ──submit──> pending_approval ──approve(owner)──> approved ──sign(both langs)──> signed ──activate(owner)──> active
                       │ rejected(owner)                       │
                       └──> draft                              │
approved/signed/active ──cancel(owner)──> cancelled (terminal)
active ──(computed)──> fully_paid ──(completed transfer)──> ownership_transferred (terminal-ish) ──archive──> archived
any ──archive(owner)──> archived (terminal)
```

### Payment status
```
recorded ──allocate(partial)──> partially_allocated ──allocate(full)──> allocated
recorded ──reverse(full payment)──> reversed
partially_allocated ──reverse(partial allocation)──> recorded (if no active allocations remain and effective payment > 0)
partially_allocated ──reverse(partial allocation)──> partially_allocated (if active allocations remain below effective payment)
partially_allocated ──reverse(full payment)──> reversed
allocated ──reverse(allocation)──> partially_allocated (if active allocations remain below effective payment)
allocated ──reverse(full payment)──> reversed
```

### Allocation status
```
active ──reverse──> reversed
```

### Ownership transfer status
```
pending ──submit evidence──> in_progress ──verify──> verified ──complete(owner)──> completed
pending/in_progress/verified ──reject──> rejected
pending/in_progress ──cancel──> cancelled
```

---

## 14a. Additional consistency checks (owner review)

- **Multiple submitted/active contracts for same vehicle:** prevented by `ux_contracts_active_vehicle` partial unique index (§4.1). Multiple drafts may reference the same vehicle. A vehicle can have a new submitted contract only after the previous one reaches `ownership_transferred`, `cancelled`, or `archived`.
- **Reversal when amount unallocated:** allowed. The reversal reduces `effective_payment_amount`; unallocated portion is simply removed from effective collection. Allocation adjustments are applied atomically; if reversal amount exceeds active allocations, the remainder reduces unallocated credit. No blocking constraint.
- **fully_paid recalculation after refund/schedule amendment:** `recomputeContractStatus` is invoked after every reversal, refund, waiver, allocation, and schedule change. If conditions no longer hold, status reverts from `fully_paid` to `active` with a `contract_approval_history` entry. After a schedule amendment (new version + new installments), old installments are cancelled and new ones created; required_total recomputed. No manual override.
- **Ownership transfer history integrity:** transfer records are never deleted by contract cancellation or payment reversal. Cancellation of a contract does not remove transfer history. A payment reversal after a completed transfer flags `owner_review_required` (does not erase the transfer). Transfer history remains intact for audit.

## 15. Migration plan (not executed)

Contract tables: 11 (contract_sequences + 10 domain tables), all listed in `CONTRACT_TABLES`.

1. Owner approves this document.
2. Create `src/db/contract-ddl.ts` (SQLite flavour) + `CONTRACT_ADDITIONS` (empty initially).
3. Create `src/db/contract-schema.ts` with `ensureContractSchema()` registered after `ensureCustomerSchema()`.
4. Register in `app.ts`: `ensureContractSchema()` + mount `/api/contracts` router.
5. Register in `scripts/migrate.ts`: import + call + plan entry + `REQUIRED_TABLES`/`REQUIRED_COLUMNS`.
6. Add subject/action constants to `src/services/crm-types.ts`.
7. Add permission strings (`contracts.read`/`contracts.write`) to `require-admin.ts` matrix.
8. Create `src/routes/contracts.ts` following `loans.ts`/`finance.ts` patterns.
9. Add tests (§16) before/with code.
10. Run `npm run typecheck`, `npm test`, `npm run test:postgres`, `npm run build`.
11. Owner-approved production migration via `npm run migrate` with backup verification.

No step executes until owner approval.

---

## 16. Test plan

Schema:
- All eleven tables created and reachable via shared driver.
- Additive migration mechanism adds a missing column to a pre-created table.
- DDL stays inside verified `engineSql()` subset; postgres parity.
- No unique index on semantic columns beyond declared uniques.
- No `ALTER`/`DROP` of existing tables; `cars`/`leads`/`commission_*` untouched.
- No CASCADE in contract DDL (all RESTRICT).

Repositories/routes:
- Create contract requires existing customer; suggests duplicates.
- Rejects unknown fields.
- Auth: unauthenticated 401; employee permissions enforced; owner-only approval/sign/activate/cancel/transfer/refund.
- Status transitions validated and logged; invalid transitions 409.
- fully_paid computed, not manually set; reverts on reversal.
- Installment balance computed from allocations; no stored paid amount.
- Allocation many-to-many; over-allocation rejected.
- Partial reversal atomic; active allocations never exceed effective payment.
- Payment reference uniqueness per contract.
- Reversal/refund records preserve original payment.
- Both language copies required for signing; pinned to same version; immutable once signed.
- Amendments create new version + reapproval; signed docs never overwritten.
- Ownership transfer not auto-completed by full payment.
- Registered owner stored as separate legal party with authorization/undertaking docs.
- Commission link optional; no auto receipt creation; unlink preserves both sides.
- Schedule reconciliation validated (sum of all installments including deposit = agreed_price_rwf; rounding on final).
- Concurrency tests for payment posting and allocation.
- Deposit test: 30M contract with 10M deposit → schedule sums to 30M (10M deposit + 20M monthly); deposit has own due date and allocation.
- Effective collection tests: full reversal, partial reversal, multiple reversals, unallocated payment, pending (unapplied) reversal.
- Partial allocation reversal test: reverse an allocation and insert replacement for same (payment, installment) without uniqueness violation; history retained.
- Refund approval tests: pending→approved→applied; rejected reversal cannot be applied; approval fields populated.
- Document uniqueness tests: multiple document types per version/language allowed; duplicate active copy rejected; signed document immutable; revision creates new row; original signed document preserved with integrity hash.
- Vehicle uniqueness test: second submitted/active contract for same vehicle rejected; multiple drafts allowed.
- Reversal-when-unallocated test: payment with no allocations can be fully/partially reversed.
- fully_paid recompute tests: reverts to active after reversal; handles schedule amendment.
- Ownership transfer history test: cancellation/reversal does not delete transfer records; flag raised.
- Effective payment tests: pending, rejected, approved-but-not-applied, partially applied, fully applied reversals.
- Document revision tests: multiple revisions without overwriting signed doc; duplicate active copy rejected; signed immutability.
- Lifecycle vehicle requirement tests: submission/approval/signing/activation rejected without physical_vehicle_id; draft allows null.
- Draft handling tests: unused drafts archived; archiving retains physical_vehicle_id for audit, releases any separately created reservation/lock, and does not imply the vehicle remains reserved or locked.
- Identity access tests: ordinary employee cannot see full registered-owner identity; generic admin who is not the Owner cannot see full registered-owner identity; only a session passing the verified owner-specific authorization check can access unmasked identity; access is audited; private storage keys are never returned to unauthorized sessions. (Discovery requirement if owner mechanism unverified.)
- Owner-review tests: raise financial exception after transfer; clear only by owner; flag independent of status.
- Document revision tests: new revision without overwriting signed doc; duplicate current copy rejected; is_current pointer toggles.
- Document integrity tests: hash verification on retrieval; signed document content and hash immutable.
- Sequence tests: concurrency-safe CTR-YYYY-NNNNNN generation on SQLite and Postgres.
- Status precedence tests: reversal before transfer reverts fully_paid; reversal after transfer preserves ownership_transferred and flags review.
- Reversal funds tests: reversal against allocated, unallocated, and combination; over-reversal rejected.
- Reversal idempotency tests: duplicate submission returns existing reversal; concurrent requests do not double-apply; cumulative applied reversals never exceed effective funds; same-key/same-payload retry returns existing; same-key/different-payload returns 409.
- Draft/vehicle tests: physical_vehicle_id nullable in draft; required for submit/approve/sign/activate; archiving an unused draft retains physical_vehicle_id for audit, does not automatically clear the vehicle association, releases a separately created reservation/lock if one exists, and does not imply that retaining the association means the vehicle remains locked.

Integration/regression:
- Existing 837 tests remain green.
- Finance tests (`phase16e`) unchanged and passing.
- Postgres parity tests for new tables.

---

## 17. Unresolved business questions (with proposed defaults)

1. Contract reference number format → globally unique sequential (CTR-YYYY-NNNNNN).
2. Installment schedule generation → monthly, equal amounts, rounding on final.
3. Overpayment handling → excess held as unallocated customer credit.
4. Refund approval → owner-only.
5. Commission allocation → not in Phase 1.
6. Registered owner details/authorization → separate legal party + private docs.
7. Amendments → new version + reapproval.
8. Notifications → WhatsApp deferred until core stable.
9. Evidence requirements for ownership transfer → TBD spec.
10. Retention policy for signed documents → TBD spec.

---

## 18. Explicit statement

No DDL has been created. No migration has been executed. No production data has been modified. No source files have been modified. Awaiting final owner approval before CMS-003.
