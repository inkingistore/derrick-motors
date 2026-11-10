# Derrick Motors Admin & CRM — Baseline Audit

Audit date: 2026-11-09  
Scope: uploaded project ZIP, sanitized working copy. This document records the baseline before implementation.

## 1. Executive summary

The project is an existing Express + TypeScript application with a vanilla HTML/CSS/JavaScript admin panel. It is not a blank project and should not be rewritten. The current code already contains a vehicle inventory admin, public lead intake, a dealer/vehicle CRM, a customer-profile repository foundation, WhatsApp/AI integrations, charging information, discovery/scraping tools, and reports/settings pages.

The largest gap is not the absence of a CRM foundation; it is that the Customer foundation is intentionally not activated by application startup and has no full customer workflow/API/UI yet. Authentication is also a single shared admin-password session, not individual employee accounts with roles.

## 2. Existing architecture map

| Area | Current implementation | Main paths |
|---|---|---|
| Server | Express 4 + TypeScript | `src/index.ts`, `src/app.ts` |
| Admin UI | Single-page vanilla HTML/CSS/JS with hash navigation | `public/admin/index.html`, `public/admin/admin.css`, `public/admin/admin.js` |
| Authentication | One configured `ADMIN_PASSWORD`; stateless signed session cookie; `requireAdmin` checks `session.isAdmin` | `src/routes/admin-auth.ts`, `src/middleware/require-admin.ts`, `src/middleware/stateless-session.ts` |
| Database | Shared SQLite/Postgres driver abstraction | `src/db/connection.ts`, `src/db/driver.ts`, `src/db/sqlite-driver.ts`, `src/db/pg-driver.ts`, `src/db.ts` |
| Public inventory | Existing `cars` repository/routes and public car pages | `src/db/cars.ts`, `src/routes/cars.ts`, `public/` |
| Public leads | JSON-document lead store and public intake | `src/db/leads.ts`, `src/routes/leads.ts` |
| Dealer CRM | Dealers, models, physical vehicles, offers, offer photos, activity events | `src/routes/crm.ts`, `src/db/crm-ddl.ts`, `src/db/crm-schema.ts`, repositories in `src/db/` |
| Customer foundation | Canonical customer profile, duplicate suggestions, archive, links to original leads | `src/db/customer-ddl.ts`, `src/db/customer-schema.ts`, `src/db/customers.ts`, `src/services/customer-types.ts` |
| AI / WhatsApp | Existing AI services and WhatsApp routes | `src/services/ai-agent.ts`, `src/services/agent.ts`, `src/services/whatsapp.ts`, `src/routes/whatsapp.ts` |
| Financing | Existing vehicle financing-plan logic; not yet a customer loan-application workflow | `src/services/financing.ts` |
| Tests | Vitest suite under `src/tests` | `vitest.config.ts`, `src/tests/` |

## 3. Confirmed current capabilities

- Existing Admin shell uses a sidebar and top header; mobile sidebar/scrim behavior already exists.
- Existing views include Dashboard, Vehicle Inventory, Customers & Leads (currently lead-oriented), Test Drives, EV Charging, CRM, AI Tools, Reports & Analytics, Website Settings, and System Settings.
- Existing CRM API is mounted at `/api/crm`; route handlers use `requireAdmin`.
- CRM schema is registered in `createApp()` through `ensureCrmSchema()` and is additive to the public `cars` and `leads` stores.
- The customer repository supports create/get/find/list/search/update/status/archive/count, near-duplicate suggestions, and many-to-many links to original leads.
- Customer records use append-only activity events for key changes; archiving is used instead of hard deletion.
- Existing tests explicitly protect the customer schema from being activated at startup. `src/tests/customer-boot-safety.test.ts` will need to be intentionally revised if/when activation is approved and implemented.
- The project has existing AI and WhatsApp code, so future work should extend these integrations rather than replace them.

## 4. Confirmed gaps against the agreed Digital Head Office

1. **Customer CRM activation and workflow:** Customer tables/repository exist, but `src/app.ts` does not import/register `customer-schema.ts`; there is no complete customer API and Customer 360 UI.
2. **Employee identity and permissions:** `requireAdmin` currently checks only `req.session.isAdmin`. Login accepts one shared `ADMIN_PASSWORD`. There are no individual employee accounts, roles, ownership rules, or per-module permissions.
3. **Customer source and referrals:** No complete structured source/referrer attribution workflow was found in the customer foundation.
4. **Customer ownership and follow-up:** No full assigned-employee, task, next-action, due-date, or overdue workflow was found in the customer foundation.
5. **Showroom handoff and partner tracking:** Dealer CRM exists, but the agreed customer-to-showroom referral/handoff, acceptance, visit confirmation, and referral-protection workflow is not yet implemented as a complete customer deal workflow.
6. **Customer loan tracking:** Existing financing logic is not a bank loan application tracker linked to a customer/deal, bank, submitted documents, decision, and follow-up.
7. **Commission and referral rewards:** No confirmed implementation of the agreed calculation: showroom partner gets 20% of commission actually received; referrer reward is 10% of the remaining net commission after that share. Expected and received commission must remain separate.
8. **Executive Overview:** Existing dashboard is inventory/leads/integrations oriented; it does not yet provide the agreed customer/deal/loan/showroom/finance executive view and My Work Today.
9. **AI command support:** Existing AI integrations are present, but the agreed CRM-aware floating assistant, event confirmation safeguards, and approval boundaries need to be completed.
10. **Audit and privacy:** Existing CRM activity history is useful, but role-scoped access and broader audit coverage for customer, loan, referral, payout, and employee actions are missing.

## 5. Important implementation risks and safeguards

- Preserve public APIs and public `cars` / `leads` data. Do not replace the JSON lead store as part of the first UI phase.
- Activate the customer schema only after a reviewed, additive boot plan and tests. The current boot-safety test is intentionally asserting that it is not activated.
- Do not introduce employee roles by trusting a client-supplied role or employee ID. Identity and permission checks must be enforced server-side on every protected route.
- Financial summaries must be derived from verified transaction records. Do not count an expected commission as received, or mark a purchase/visit/loan approval based only on an AI interpretation.
- Keep referral reward calculations private to authorized management roles. Do not expose the internal 10% policy in customer-facing or referrer-facing communications by default.
- Do not make customer or loan records public. Use least-privilege permissions and audit sensitive reads/changes where appropriate.
- Vercel has an ephemeral filesystem. New uploads/documents must use configured durable storage; do not rely on local disk for persistent production files.
- No production database, live secrets, commit, push, or deployment actions are part of this audit.

## 6. Agreed implementation sequence

### Phase 0 — Baseline audit (current)
- Map architecture and existing features.
- Identify schema activation, auth, route, UI, and test constraints.
- Keep the working copy sanitized and isolated.

### Phase 1 — Admin foundation and Executive Overview
- Refine the existing dark admin shell into the agreed Executive Dark direction with blue accent.
- Preserve hybrid sidebar + topbar navigation.
- Build an Executive Overview with verified KPIs, all agreed finance indicators, My Work Today, and combined priority attention.
- Keep metrics explicitly marked unavailable until supported by real records; do not fabricate data.

### Phase 2 — Customer 360
- Activate the existing canonical customer foundation safely.
- Add protected customer API and UI, source attribution, assigned employee, needs/budget, activity timeline, linked original leads, and duplicate suggestions.

### Phase 3 — Showroom network and handoffs
- Extend existing dealers/CRM with customer assignment, partner handoff, acceptance, visits, outcomes, and follow-up.

### Phase 4 — Loans and finance
- Add customer-linked loan applications and bank follow-up.
- Add commission receivable/received, partner payable/paid, referrer reward due/paid, and approval/audit records.

### Phase 5 — Tasks, roles, and AI/WhatsApp
- Add individual employee identities and server-enforced roles/permissions.
- Add tasks, reminders, CRM-aware AI panel, and approved WhatsApp workflows.

### Phase 6 — Reports, hardening, and handoff
- Add business reports, privacy/security checks, regression tests, deployment checklist, and sanitized OpenCode handoff instructions.

## 7. Verification status

- Runtime available in this workspace: Node `v22.16.0`, npm `10.9.2`.
- Dependencies were not present in the uploaded working copy.
- `npm ci` did not complete within two separate execution windows (120 seconds and 300 seconds); partial `node_modules` was removed afterward. No test/build result is claimed.
- `node --check public/admin/admin.js` passed. A targeted static check of the dashboard mounts, API calls, blue token, and responsive styles passed. This is not a substitute for the Vitest suite or a browser QA pass.
- Phase 1 has now begun: `public/admin/index.html`, `public/admin/admin.js`, and `public/admin/admin.css` were updated in the isolated working copy to add the Executive Overview structure, verified-source KPI loading, transparent finance placeholders, work/priority empty states, pipeline stages, responsive layout, and the blue accent direction.
- No production database was contacted or modified.

## 8. Current implementation status

Phase 1 is in progress. The Executive Overview is now laid out inside the existing admin shell. Its live KPIs currently use saved inquiries, public inventory, and active dealer records only. Active deals, bank loans, completed broker sales, and all six financial indicators remain explicitly unavailable because the project does not yet have verified records for those business events. The pipeline displays the agreed stages without invented counts.

The next step is to obtain a working dependency install, run the full existing test suite, address regressions, and then continue with the first customer API/UI increment. Do not activate customer schema startup until its current boot-safety test and the additive schema plan have been deliberately updated and reviewed.


## 9. Implementation update — Customer Office foundation

Work performed in the sanitized copy after the baseline audit:

- Added `src/routes/customers.ts` with admin-protected list, create, detail, update, status, archive, duplicate-candidate, and lead-link endpoints.
- Registered `ensureCustomerSchema()` explicitly after `ensureCrmSchema()` in `src/app.ts`; removed the customer schema module's import-time registration side effect so the dependency order is deliberate.
- Updated `customer-boot-safety.test.ts` to assert the approved startup behavior and updated repository tests to register the schema explicitly.
- Added a Customer Office page to `public/admin/index.html` and its list/search/create/archive behavior to `public/admin/admin.js`; added responsive form styling to `public/admin/admin.css`.
- Extended the customer schema additively with acquisition source, source/campaign label, referrer name/contact, vehicle interest, and min/max RWF budget. Existing installations receive these columns through the schema additions list. Added repository tests for attribution and camel-case partial updates.
- Customer records remain private behind `requireAdmin`. Archiving preserves the record and audit history. Existing lead records are not rewritten; links are separate.

### Verification update

- `node --check public/admin/admin.js`: passed.
- Python HTML parser: passed.
- CSS brace-balance check: passed.
- Static checks found the expected Customer Office hooks and nine customer route declarations; each endpoint declaration applies `requireAdmin`.
- `tsc --noEmit` could not run because project dependencies/type definitions are not installed (`TS2688: Cannot find type definition file for 'node'`). Full Vitest/build/browser verification remains outstanding.

### Known remaining gaps in Customer Office

This increment is a profile CRUD foundation only. Structured acquisition source/referrer, assigned employee, vehicle requirements/budget, tasks/follow-ups, showroom handoffs, loans, and finance are not yet implemented. Employee assignment must wait for server-side employee identities and roles; do not store unverified client-supplied employee IDs.

## Employee identity and access control (implementation in progress)

- Added an additive `employees` table; employee passwords are stored as salted scrypt hashes, never plaintext.
- Added separate employee login (`POST /api/admin/employee-login`) while retaining the existing owner `ADMIN_PASSWORD` login.
- Employee roles currently defined: `sales`, `finance`, `operations`, `viewer`. Permission mapping is centralized in `src/services/employee-access.ts`.
- Owner-only employee administration endpoints: `GET/POST /api/admin/employees`, `PATCH /api/admin/employees/:id/status`, and `POST /api/admin/employees/:id/reset-password`.
- Employee sessions include employee id, role and auth version. Protected requests re-check active status and auth version, so disabling an account or resetting its password revokes existing sessions.
- Employee API access is allowlisted in `src/middleware/require-admin.ts`; unlisted subsystems remain owner-only. Current permissions are intentionally conservative.
- This is backend foundation only; the employee management UI and granular per-customer assignment filtering are not yet implemented. Finance/tasks routes are not yet present, so those permissions do not grant access to nonexistent features.


## 10. Customer assignment and follow-up UI update

- Added owner-facing employee assignment controls to the Customer Office list. Current assignment is loaded from the protected customer assignment endpoint; reassignment uses the owner-only assignment route and preserves assignment history.
- Added a follow-up creation form with customer, employee, due date/time, priority and description fields. Employees create tasks for themselves; owners can assign tasks to active employees.
- Added an open follow-up table with completion actions and connected the Executive Overview task feed to real `/api/tasks` records due today or overdue.
- Employee task lists remain scoped by the authenticated employee session; owner task lists can be filtered through the API.
- Static verification: `node --check public/admin/admin.js` passes. Full Vitest/build verification remains pending because project dependencies are not installed in this isolated workspace.
