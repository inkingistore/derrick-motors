# LOCAL PROJECT DISCOVERY REPORT

## 1. Current project architecture

The current local project is the original Derrick Motors Express/TypeScript application with a large set of uncommitted additions. It now contains the original public catalog, scraping/discovery, charging, and admin foundations plus new internal business modules:

- CRM (`src/routes/crm.ts`, `src/db/*` CRM repositories)
- Customers (`src/routes/customers.ts`, `src/db/customers.ts`)
- Tasks (`src/routes/tasks.ts`, `src/db/work.ts`)
- Finance and commissions (`src/routes/finance.ts`)
- Loans (`src/routes/loans.ts`)
- Owner approvals (`src/routes/owner-approvals.ts`)
- Showroom partnerships and referrals (`src/routes/showroom-partnerships.ts`)
- Employee authentication and permissions (`src/db/employees.ts`, `src/services/employee-access.ts`)
- WhatsApp inbox (`src/db/whatsapp-inbox.ts`, `src/services/whatsapp.ts`)
- New database DDL modules: `employee-ddl.ts`, `finance-ddl.ts`, `partnership-ddl.ts`, `whatsapp-ddl.ts`, `work-ddl.ts`, `work-schema.ts`, `whatsapp-schema.ts`, `employee-schema.ts`

Route registration in `src/app.ts` now mounts `/api/customers`, `/api/tasks`, `/api/finance`, `/api/loans`, `/api/owner-approvals`, and `/api/showroom-partnerships`, in addition to the original routes. CRM schema activation remains in place.

## 2. Newly discovered files and features

### New backend modules
- `src/routes/customers.ts`: customer profiles, assignment, source/referral review, owner approval.
- `src/routes/tasks.ts`: employee/customer task management.
- `src/routes/finance.ts`: commission cases, receipts, payouts, owner approval of referrer terms.
- `src/routes/loans.ts`: bank loan applications and status.
- `src/routes/owner-approvals.ts`: consolidated owner review queue.
- `src/routes/showroom-partnerships.ts`: showroom partner agreements and customer referrals.
- `src/db/employees.ts`: employee accounts, roles, sessions, auth versions.
- `src/db/work.ts`: tasks and customer assignment history.
- `src/db/whatsapp-inbox.ts`: WhatsApp message inbox storage.
- `src/db/finance-ddl.ts`, `partnership-ddl.ts`, `employee-ddl.ts`, `work-ddl.ts`, `whatsapp-ddl.ts`: new typed schemas.

### New frontend/admin additions
- Admin UI now includes CRM, customer, finance, loan, task, employee, owner-approval, showroom-partnership, and WhatsApp-related screens and logic.
- New docs describe bank loans, owner approvals, showroom partnerships, reports, WhatsApp communication, and CRM completion tracking.

### New tests
- `src/tests/employee-access.test.ts`
- Existing tests expanded for customers, CRM, public API hardening, and employee access.

## 3. Changes not covered in the previous audit

The previous audit did not cover:
- Employee login and role-based permissions.
- Customer assignment and owner approval workflows.
- Finance/commission case lifecycle.
- Bank loan management.
- Showroom partnership and referral tracking.
- Owner approval center.
- WhatsApp communication center.
- Task management and activity history extensions.

These additions significantly expand the application beyond the earlier CRM-only scope.

## 4. Existing features that have been expanded

- `requireAdmin` now supports employee sessions with permission checks and suspended-account invalidation.
- `stateless-session.ts` now carries employee identity, role, and auth version.
- Admin authentication now supports employee login and permission-aware access.
- CRM activity log vocabulary now includes customer, finance, loan, referral, and showroom events.
- Admin panel has new navigation and screens for the expanded modules.
- Public API hardening tests were updated.

## 5. Duplicate or conflicting implementations

Potential conflicts:
- `finance.ts` uses activity subjects/actions not originally present in `crm-types.ts` (type errors).
- `showroom-partnerships.ts` redeclares `session` in the same scope.
- `tasks.ts` has a nullable employee ID type mismatch.
- Some `sql.exec` calls use parameters although the driver signature only accepts SQL text.
- CRM and customer schemas both depend on the shared `activity_events` table; ordering and ownership should be documented carefully.
- The new employee permission model changes the meaning of `requireAdmin`, which may affect existing routes that expect only owner access.

## 6. Missing integrations

- Frontend integration for some new modules may be incomplete or inconsistent.
- Finance and loan reporting integration with the existing Reports page needs verification.
- WhatsApp inbox integration may require external Meta credentials and webhook configuration.
- Employee role management UI may not be fully connected.
- Owner approval center may depend on data produced by other modules.

## 7. Security concerns

- Employee sessions are now supported, but every sensitive route must be reviewed against the new permission matrix.
- Finance, customer, referral, and loan endpoints expose sensitive data and must enforce owner-only or role-specific access.
- Suspended employee accounts are checked through `sessionIsValid`, which is good, but caching and race conditions should be tested.
- `requireAdmin` now mixes owner and employee authorization; any route that assumes owner-only access must be explicitly protected.
- Sensitive financial and referral information must not be exposed in logs, errors, or frontend responses.
- Customer assignment restrictions must be enforced server-side, not only in the UI.

## 8. Database changes and migration status

New additive schemas include:
- `employees`
- `work` / tasks
- `customers`
- `finance` tables
- `showroom_partnerships` / `customer_referrals`
- `whatsapp_inbox`
- `activity_events` (shared)

Schema initialization is registered in `src/app.ts` through `ensure*Schema()` calls. These are additive and do not modify `cars` or `leads`, but PostgreSQL compatibility and migration safety still need verification.

## 9. Features that appear complete versus incomplete

### Appears implemented
- Employee authentication and permissions.
- Customer profiles and assignment.
- Owner approval workflow.
- Finance and commission cases.
- Loans.
- Tasks.
- Showroom partnerships and referrals.
- WhatsApp inbox foundation.
- Reports integration notes.

### Appears incomplete or unverified
- TypeScript build currently fails due to the issues listed above.
- Full integration tests were not run successfully in this discovery pass.
- PostgreSQL compatibility for new schemas is not verified.
- Some frontend/API connections may be incomplete.
- Security and financial-integrity tests need expansion.

## 10. Recommendations for the next development phase

1. Fix all TypeScript errors before further feature work.
2. Run the full test suite and resolve failures.
3. Verify all new schemas against a disposable PostgreSQL instance.
4. Complete a security audit of employee roles and sensitive endpoints.
5. Add financial-integrity tests for commission calculations, receipts, and payouts.
6. Verify customer assignment and owner-only approvals end-to-end.
7. Document environment variables and external service setup.
8. Review the admin UI for consistency and usability.

## Summary of previously unknown additions

The current local project contains a substantial expansion beyond the earlier CRM/inventory work. It now includes employee authentication and role-based access, customer management, owner approvals, task management, finance and commission tracking, bank loan management, showroom partnership and referral workflows, WhatsApp inbox foundations, and expanded admin UI and documentation. These additions are significant and require thorough testing and security review before production use.

## Post-discovery corrections (minimal, to restore type safety)

The following small fixes were applied after discovery to make the project type-check and build:

- src/routes/showroom-partnerships.ts: removed duplicate session declaration; replaced sql.exec with sql.run.
- src/routes/finance.ts: replaced sql.exec with sql.run.
- src/routes/customers.ts: imported ctivity; replaced sql.exec with sql.run.
- src/routes/tasks.ts: normalized nullable employee ID.
- src/services/crm-types.ts: added missing activity subjects and actions for finance, customer, and showroom flows.

Result: 	sc --noEmit and 
pm run build now pass. Targeted tests: 170 passed.

## Post-discovery verification notes

- PostgreSQL DDL verification: all current schemas executed successfully in an isolated pg-mem PostgreSQL emulation after correcting DDL order (partnership tables before finance tables). Tables created: 37, including employee, customer, task, finance, loan, showroom, WhatsApp, CRM, discovery, charging, and core tables.
- TypeScript typecheck: passed after minimal fixes.
- Production build: passed.
- Full test suite: 5 scraper test files failed due to missing external fixture files in the local temp directory; 666 tests passed otherwise.
- No production database was connected or modified.
