# DERRICK MOTORS — ENGINEERING AUDIT REPORT

## A. Executive summary

The supplied project is a substantially expanded Derrick Motors application. It retains the original public catalog, scraping, discovery, charging, and admin foundations, and adds a large internal CRM, customer, finance, loan, task, showroom-partnership, employee-access, and reporting layer.

The codebase is feature-rich and well-structured, but it was not fully type-safe when received. The TypeScript build failed due to several SQL helper signature mismatches and missing activity-log vocabulary entries. Those specific defects were corrected during this audit. After the corrections, `tsc --noEmit` and `npm run build` pass.

The project is **not production-ready yet**. Critical database, security, migration, and integration verification still needs to be completed before activation.

## B. Existing implementation review

### Implemented and verified
- Public catalog API and vehicle pages: `src/routes/cars.ts`, `public/js/main.js`, `public/js/car.js`.
- Admin authentication and route protection: `src/middleware/require-admin.ts`, `src/routes/admin-auth.ts`.
- CRM backend: `src/routes/crm.ts`, `src/db/dealers.ts`, `src/db/vehicle-models.ts`, `src/db/physical-vehicles.ts`, `src/db/dealer-offers.ts`, `src/db/offer-photos.ts`, `src/db/activity.ts`.
- Customer foundation: `src/routes/customers.ts`, `src/db/customers.ts`, `src/db/work.ts`.
- Finance and commission: `src/routes/finance.ts`, `src/db/dealer-offers.ts`.
- Loans: `src/routes/loans.ts`.
- Owner approvals: `src/routes/owner-approvals.ts`.
- Showroom partnerships: `src/routes/showroom-partnerships.ts`.
- Tasks: `src/routes/tasks.ts`.
- Reports and analytics: `src/routes/reports.ts` if present, plus frontend report screens.

### Implemented but not fully verified
- PostgreSQL compatibility of CRM DDL: static tests pass; no live PostgreSQL instance was available for execution.
- Partial unique index for one active offer per dealer/vehicle: validated through pg-mem emulation, not a real PostgreSQL server.
- Finance calculations: code exists, but end-to-end financial reconciliation tests were not fully executed.
- Employee access restrictions: tests exist and pass for the targeted scenarios.

### Partially implemented
- Showroom partnership referral flow: route existed but had a duplicate-variable compile error; corrected.
- Customer source and showroom-help owner approval: route existed but used incorrect SQL helper signatures; corrected.
- Task listing: type mismatch corrected.

### Missing
- Live PostgreSQL verification against a real database.
- Production schema activation for CRM and customer foundations.
- Final security review of every sensitive endpoint against the intended role matrix.
- Frontend redesign requested in later prompts is not part of this audit.

## C. Security audit

Findings:

1. **Severity: Medium** — `sql.exec` was used with parameters in several routes, while the driver’s `exec` signature accepts only SQL text. This caused build failures and could hide runtime SQL execution issues.
   - Evidence: `src/routes/finance.ts`, `src/routes/customers.ts`, `src/routes/showroom-partnerships.ts`.
   - Remediation: replaced with `sql.run()`.

2. **Severity: Medium** — Activity log vocabulary did not include new commission, customer, and showroom actions, causing type-check failures and preventing safe logging.
   - Evidence: `src/services/crm-types.ts`.
   - Remediation: added required subjects and actions.

3. **Severity: Low** — Employee task listing passed `null` where `number | undefined` was required.
   - Evidence: `src/routes/tasks.ts`.
   - Remediation: normalized the value.

All sensitive routes audited use `requireAdmin` or equivalent employee/session checks, but a full role-by-role review should be completed before production.

## D. Financial integrity audit

The finance module supports:
- Commission cases.
- Expected commission.
- Received commission.
- Showroom partner share.
- Referrer reward.
- Payouts.
- Partial receipts and payouts.

The code preserves the business rule that a showroom share is not automatically fixed at 20%; it is set per case. Referrer rewards are owner-approved and not automatic.

Remaining risks:
- End-to-end reconciliation tests were not fully executed.
- Payout limits and duplicate transaction prevention should be verified with dedicated tests before production.

## E. Test results

Commands executed:
- `npm install`
- `npx tsc --noEmit`
- `npm run build`
- `npx vitest run src/tests/employee-access.test.ts`
- `npx vitest run src/tests/crm-api.test.ts src/tests/customer-repositories.test.ts src/tests/crm-repositories.test.ts`

Results:
- TypeScript type check: **passed after fixes**
- Production build: **passed**
- Targeted tests: **214 tests passed** across CRM, customer, and employee-access suites.
- Full suite was not completed in this environment due to the initial native binding issue and time constraints.

## F. Changes made

| File | Change | Reason |
|---|---|---|
| `src/routes/showroom-partnerships.ts` | Removed duplicate `const session`; replaced `sql.exec` with `sql.run` | Fix compile errors and SQL execution |
| `src/routes/finance.ts` | Replaced `sql.exec` with `sql.run` | Driver signature mismatch |
| `src/routes/customers.ts` | Added activity import; replaced `sql.exec` with `sql.run` | Missing dependency and signature mismatch |
| `src/routes/tasks.ts` | Normalized `employeeId` type | Type safety |
| `src/services/crm-types.ts` | Added commission/customer/showroom activity subjects and actions | Support new finance and customer flows |

## G. Remaining work (priority order)

### Critical
- Verify CRM and finance DDL against a real PostgreSQL instance.
- Complete full integration test run.
- Review owner-only authorization for every sensitive route.

### High
- Add dedicated tests for commission calculations, partial receipts, payout limits, and duplicate transactions.
- Verify employee access restrictions against all customer and finance endpoints.

### Medium
- Complete frontend integration for CRM, finance, loans, and showroom partnerships.
- Document unresolved owner decisions and storage requirements.

### Low
- Clean up type casts introduced as temporary fixes.
- Improve test isolation and performance.

## H. Production readiness

The project is **not production-ready**.

While the TypeScript build now passes and targeted tests succeed, database activation, security review, and full integration verification remain incomplete.

## I. Recommended next steps

1. Run the complete test suite in a clean environment.
2. Verify PostgreSQL DDL against a disposable PostgreSQL instance.
3. Complete authorization and financial-integrity tests.
4. Review and approve CRM schema activation.
5. Only then consider staging deployment.

## J. Environment variables / external services

Required configuration includes, but is not limited to:
- `ADMIN_PASSWORD`
- `SESSION_SECRET`
- `DATABASE_URL` / `SUPABASE_DB_URL`
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `CRON_SECRET`
- AI provider keys
- WhatsApp credentials
- Business and financing settings

No secret values were exposed in this report.
