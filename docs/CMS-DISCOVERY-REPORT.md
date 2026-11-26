# Contract Management System — Architecture Discovery Report

**Task IDs:** CMS-001 (architecture discovery), CMS-002 (schema/integration proposal)
**Status:** Discovery complete. **No production data modified. No migrations executed.**
**Baseline tests:** `npm run typecheck` clean; `npm test` = 58 files / 837 tests passed (local SQLite). `npm run test:postgres` not rerun in this pass.

> **Blocker (see §7):** The Contract Management System Technical Specification referenced as the implementation baseline (`pasted-context-1.txt`) was **not present** in the working tree, repository history, or local filesystem at the time of discovery. Everything in §3 and §5 that names *contract-specific* business rules, statuses, documents, or required tables is therefore a **preliminary inference** drawn from the existing CRM domain model (EV brokerage / dealer / customer / finance). The exact spec must be supplied and reconciled before any DDL is written. No contract tables have been added.

---

## 1. Existing reusable tables and services

The system is a single Express/TypeScript app with one shared SQL driver (`src/db/connection.ts`, `src/db/driver.ts`) that speaks both SQLite (local/dev/tests) and PostgreSQL (production/Supabase) through `engineSql()`. All new work must follow the same dual-engine pattern: DDL in a `*-ddl.ts` file written in SQLite flavour, registered via an `ensure*Schema()` function queued as an init task, with additive column migrations in a `*_ADDITIONS` array. Nothing is hard-deleted; archiving + `activity_events` is the audit model.

### 1.1 Reusable tables (already in production schema)

| Table | Owner module | Reusable for contracts? | Notes |
|---|---|---|---|
| `customers` | `customer-ddl.ts` / `customers.ts` | **Yes — canonical party** | Canonical customer profile (Option A). Name/phone/email/WhatsApp/location/budget/vehicle interest, status, archive. Never merge on name/phone. |
| `customer_leads` | customer-ddl | Yes | Soft link customer↔lead (leads is a JSON doc table, no FK). |
| `customer_consent_events` | customer-ddl | Yes | WhatsApp consent audit trail. |
| `customer_roles` | broker-application-ddl | Yes | Role grants (e.g. `BROKER`). |
| `customer_referrals` | partnership-ddl | Yes | Customer→dealer referral with protection window, owner approval, purchase confirmation. |
| `showroom_partnerships` | partnership-ddl | Yes | Dealer partnership terms, partner share %. |
| `commission_cases` | finance-ddl | **Yes — finance truth** | Sale/commission case: customer, dealer, referral, loan, sale price, expected commission, partner/referrer terms, owner approval, sale confirmed. |
| `commission_receipts` | finance-ddl | **Yes — payment truth** | Actual money received per case (amount, date, reference, received from, evidence, recorded by). Unique `(case_id, payment_reference)`. |
| `commission_payouts` | finance-ddl | Yes | Partner/referrer payouts derived from receipts. |
| `loan_applications` / `loan_documents` | finance-ddl (LOAN_DDL) | Yes | Bank loan application + private doc metadata. |
| `dealers` | crm-ddl | Yes | Dealer/showroom identity, status, contacts. |
| `vehicle_models` | crm-ddl | Yes | Canonical model, review/publication status, listing price. |
| `physical_vehicles` | crm-ddl | **Yes — subject asset** | Specific car unit: VIN, plate, condition, mileage, colour, location, ownership, operational status, soft `cars_id` link. |
| `dealer_offers` | crm-ddl | Yes | Dealer ask price/availability per (dealer, unit). |
| `offer_photos` | crm-ddl | Yes | Private/public photo references + representative flag. |
| `activity_events` | crm-ddl (shared) | **Yes — single audit log** | Append-only, soft subject `(subject_type, subject_id)`. Must be extended with new subject/action constants, not a second log. |
| `employees` | employee-ddl | Yes | Staff identity, role, status, auth version. |
| `customer_assignments` / `followup_tasks` | work-ddl | Yes | Assignment history + follow-up tasks. |
| `cars` / `leads` | schema.ts (core) | Read-only reference | JSON-doc tables; `leads` is an inquiry record, never rewritten. `cars` is public listing. Contract module must NOT write these except through the existing publish/withdraw gates. |
| WhatsApp tables | whatsapp-ddl | Possibly (notifications) | Conversations/messages/templates/consent. Reuse for contract notifications rather than new messaging. |

### 1.2 Reusable services / patterns

- **Repositories:** `customers`, `dealers`, `vehicleModels`, `physicalVehicles`, `dealerOffers`, `offerPhotos`, `activity`, plus `loans`/`finance` route-level SQL. Pattern: `get/list/create/update/archive`, `newPublicId(prefix)`, `normalizeName`, `buildSet`.
- **Validation:** `src/services/crm-validation.ts` (`bodyOf`, `requireText`, `optionalText`, `optionalInt`, `optionalMoney`, `optionalEnum`, `rejectUnknownFields`, `ValidationError`). Unknown fields are rejected, not dropped.
- **Identity:** `src/services/crm-identity.ts` (`newPublicId`, `normalizeName`). Opaque IDs only; no semantic unique keys.
- **AuthZ:** `requireAdmin` middleware + session (`isAdmin` / `employeeId` / `employeeRole` / `authVersion`). Permission matrix in `src/services/employee-access.ts`. New module needs new permission strings (e.g. `contracts.read`/`contracts.write`) wired into `require-admin.ts`.
- **Storage:** `src/lib/storage.ts` — public buckets `cars`/`hero`, private `offers` bucket with signed URLs. Reuse for contract documents (private, signed) rather than inventing storage.
- **Audit:** `activity.log({ subjectType, subjectId, actor, action, fromState, toState, detail })`. Append-only.
- **Engine portability:** `engineSql()` rewrites `AUTOINCREMENT`/`datetime('now')`/`SERIAL`. DDL must stay inside verified subset (no CHECK, COLLATE, GENERATED, triggers, views).
- **Additive migration mechanism:** `ensure*Schema()` + `*_ADDITIONS` arrays + `sql.columns()` checks; `scripts/migrate.ts` runs them with advisory lock and verifies required tables/columns.

---

## 2. Existing payment transaction source of truth

**The finance module is the source of truth for money.** Specifically:

- **`commission_receipts`** is the authoritative record of money actually received against a `commission_case`. Each row: `amount_rwf`, `received_at`, `payment_reference` (unique per case), `received_from`, `evidence_note`, `recorded_by`. Sum of receipts vs `commission_cases.expected_commission_rwf` drives status (`expected` → `partially_received` → `received`).
- **`commission_cases`** holds the expected/quoted side: `sale_price_rwf`, `expected_commission_rwf`, partner/referrer terms, owner approval, `sale_confirmed_at`, optional `loan_id`.
- **`commission_payouts`** holds derived obligations (showroom partner, referrer reward) created at receipt time, with approval/payment lifecycle.
- **`loan_applications`** tracks bank financing separately; a bank approval/disbursement is **not** a sale and does **not** create receipts (documented in `docs/BANK-LOAN-MANAGEMENT.md`). `loan_id` on `commission_cases` links them without conflating.

**Implication for Contract Management:** If a "contract" represents a vehicle sale/purchase agreement, money should continue to flow through `commission_receipts` (receipts) and `commission_cases` (expected). A contract must **reference** these, not duplicate payment rows. If the spec instead needs contract-level payments (e.g. deposits, instalments, buyer payments), those must be modelled as new tables that either (a) reuse `commission_receipts` semantics or (b) introduce a separate ledger — and the spec must state which. This is an open question (§7).

---

## 3. Required new tables and relationships (preliminary)

Because the spec is unavailable, the following is a **proposed minimal, non-destructive** contract layer that integrates with existing entities. It is intentionally conservative and additive. It must be reconciled with the spec before implementation.

### 3.1 Proposed core tables

```
contracts
  id PK
  public_id TEXT UNIQUE (prefix 'ctr')
  customer_id FK -> customers(id) NOT NULL
  physical_vehicle_id FK -> physical_vehicles(id)  (nullable until vehicle assigned)
  dealer_id FK -> dealers(id) (nullable)
  commission_case_id FK -> commission_cases(id) (nullable, links finance)
  loan_application_id FK -> loan_applications(id) (nullable)
  contract_type TEXT  -- sale|purchase|brokerage|consignment (TBD by spec)
  status TEXT  -- draft|pending_review|signed|active|fulfilled|cancelled|archived
  contract_reference TEXT  -- human-readable number
  agreed_price_rwf INTEGER
  currency TEXT DEFAULT 'RWF'
  deposit_rwf INTEGER
  signed_at TEXT
  effective_from TEXT
  effective_to TEXT
  terms_json TEXT  -- structured terms, not a free-form blob ideally
  notes TEXT
  created_by TEXT NOT NULL
  approved_by TEXT
  approved_at TEXT
  archived_at TEXT
  created_at, updated_at

contract_documents
  id PK
  public_id TEXT UNIQUE
  contract_id FK -> contracts(id) NOT NULL
  document_type TEXT NOT NULL
  storage_key TEXT  (private bucket-relative, signed URL only)
  status TEXT  -- requested|received|verified|rejected
  received_at TEXT
  verified_by TEXT
  notes TEXT
  created_by TEXT
  created_at

contract_events (optional)
  Prefer reusing activity_events with subject_type='contract'/'contract_document'
  rather than a new log. Add 'contract' and 'contract_document' to
  ACTIVITY_SUBJECTS and new actions to ACTIVITY_ACTIONS.
```

### 3.2 Relationships

- `contracts.customer_id` → `customers(id)` (required; reuses canonical customer).
- `contracts.physical_vehicle_id` → `physical_vehicles(id)` (soft/nullable; vehicle may be assigned later; never writes `cars`).
- `contracts.dealer_id` → `dealers(id)` (nullable).
- `contracts.commission_case_id` → `commission_cases(id)` (nullable; links to finance truth; do not duplicate payments).
- `contracts.loan_application_id` → `loan_applications(id)` (nullable).
- `contract_documents.contract_id` → `contracts(id)`.

### 3.3 Indexes

- `idx_contracts_customer`, `idx_contracts_vehicle`, `idx_contracts_status`, `idx_contracts_reference (UNIQUE)`.
- Partial unique index if spec requires one active contract per (customer, vehicle) — TBD.

### 3.4 Proposed new ACTIVITY constants

- Subjects: `contract`, `contract_document`.
- Actions: `contract_created`, `contract_updated`, `contract_status_changed`, `contract_signed`, `contract_archived`, `contract_document_added`, `contract_document_verified`, `contract_document_archived`.

---

## 4. Potential conflicts with existing CRM modules

1. **Customer identity (no auto-merge).** Contract creation must reference an existing `customer_id`; it must not create a parallel customer record or merge on name/phone. Follow the `customers.candidates()` suggestion pattern.
2. **Vehicle identity (no collapse).** Contract must point at `physical_vehicles.id`, not invent a vehicle. Must not write `cars.status` or publish/withdraw listings. Only the existing publish gate may touch `cars`.
3. **Finance/payment truth.** Contract must not create a second payment ledger that diverges from `commission_receipts`. If deposits/instalments are needed, decide whether they become receipts or a new ledger (§7).
4. **Loan semantics.** A loan approval/disbursement is not a sale; contract status must not imply loan state. Keep `loan_application_id` as a link only.
5. **Activity log coupling.** `activity_events` is shared and append-only; new subject/action strings must be added to `crm-types.ts` constants (or written as unknown names, which the log allows but tests may not). Prefer extending constants.
6. **AuthZ.** `requireAdmin` permission matrix is keyed by `baseUrl`; a new `/api/contracts` (or `/api/crm/contracts`) route needs new permission strings and matrix entries, otherwise employees get 403 or, worse, bypass.
7. **Storage privacy.** Contract documents are sensitive; must use the private `offers`-style bucket + signed URLs, not public `cars`/`hero`. Do not store bytes in DB or `public/`.
8. **Schema registration order.** New schema must be registered after `customers` (FK targets) in `app.ts` and `migrate.ts`, and must not alter `cars`/`leads`.
9. **Migrate verification.** `scripts/migrate.ts` `REQUIRED_TABLES`/`REQUIRED_COLUMNS` must be updated so production verification catches missing objects.
10. **Tests.** Existing tests assert specific table sets and DDL subsets; new DDL must stay inside the verified `engineSql()` subset (no CHECK/COLLATE/triggers/views) or postgres tests fail.

---

## 5. Proposed API integration points

Option A (preferred, consistent with existing): mount under `/api/crm` as new sub-resources, OR a separate `/api/contracts` router registered in `app.ts` like `/api/loans`. Given loans/finance already live outside `/api/crm`, a dedicated `/api/contracts` router is cleaner and matches the permission-matrix pattern. Proposed:

- `GET /api/contracts` — list (filters: customerId, vehicleId, status, includeArchived).
- `POST /api/contracts` — create (requires customerId; validates customer exists; suggests duplicates).
- `GET /api/contracts/:id` — detail + documents.
- `PUT /api/contracts/:id` — edit permitted fields (reject unknown).
- `PATCH /api/contracts/:id/status` — status transition with owner-only guards for signed/fulfilled/cancelled.
- `POST /api/contracts/:id/documents` — attach private document reference.
- `GET /api/contracts/:id/documents/:docId/preview` — signed URL (admin check first).
- `GET /api/contracts/:id/activity` — reuse `activity.forSubject`.

Integration with existing:
- Customer 360: show contracts on customer detail (read via `contracts` list by customerId).
- Physical vehicle: show contracts by vehicleId.
- Finance: link/unlink `commission_case_id`; never duplicate receipts.
- Loans: link `loan_application_id`.
- Reports: add contract counts/amounts to `/api/reports` (TBD spec).

---

## 6. Migration and testing strategy

- **No production migration now.** Discovery only.
- **Additive only:** new `*-ddl.ts` + `ensure*Schema()` + `*_ADDITIONS` (empty initially), following `crm-ddl.ts`/`customer-schema.ts` precedent.
- **Registration:** add `ensureContractSchema()` to `app.ts` after `ensureCustomerSchema()` and before routes; add to `migrate.ts` import + plan + `REQUIRED_TABLES`/`REQUIRED_COLUMNS`.
- **Dual-engine DDL:** write in SQLite flavour; verify with `engineSql('postgres', ...)` in a schema test; stay inside verified subset.
- **Idempotency:** `CREATE TABLE IF NOT EXISTS`; re-running must be a no-op.
- **No FK to `cars`/`leads`** (JSON-doc tables) — soft references only, consistent with `customer_leads` and `physical_vehicles.cars_id`.
- **Tests to add (later, after spec):** schema existence, additive migration mechanism, identity-not-a-key, archive-not-delete, permission matrix (require-admin), route validation (reject unknown fields), postgres parity.
- **Regression:** rerun full `npm test` (837) + `npm run test:postgres` + `npm run typecheck` + `npm run build` after any change. Current baseline: 837 passed.

---

## 7. Missing information / architectural blockers

1. **Spec file missing.** The Contract Management System Technical Specification (`pasted-context-1.txt`) was not available in the workspace. **Blocker for implementation.** Please provide it; all §3/§5 details above are provisional.
2. **Contract definition unknown.** Is a "contract" a vehicle sale agreement, a purchase/consignment agreement with a dealer, a brokerage agreement, or a financing agreement? Determines `contract_type`, statuses, parties, and whether it supersedes/augments `commission_cases`.
3. **Payment model unknown.** Does a contract carry its own payment schedule (deposits, instalments, buyer payments) or reuse `commission_receipts`? If new, a separate ledger + reconciliation rules are needed and must not conflict with finance truth.
4. **Document retention / e-signature.** Are contracts signed documents stored as private files, or is signing tracked as a status only? Storage bucket reuse vs. new bucket; retention policy.
5. **Numbering/sequence.** Contract reference number format and uniqueness scope (global vs. per customer).
6. **Approval workflow.** Who can create/approve/sign/cancel (owner-only vs. employee), and whether it reuses the owner-approval center.
7. **Reporting requirements.** Which contract metrics must appear in `/api/reports`.
8. **Notifications.** Whether contract lifecycle events trigger WhatsApp/email notifications (reuse whatsapp module).
9. **Whether a contract replaces or wraps `commission_case`.** Critical to avoid duplicate finance truth.
10. **Multi-currency / tax.** RWF only or other currencies; VAT/tax handling not currently modelled.

---

## Appendix — baseline verification

- `npm run typecheck`: clean (0 errors).
- `npm test`: 58 test files, 837 tests passed, 0 failed.
- No production DB touched; no migrations run.
- No new tables or code added in this pass (discovery only).
