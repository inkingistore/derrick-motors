# PHASE 16C — SECURITY & FINANCIAL HARDENING REPORT

## Endpoint inventory

Sensitive route families are mounted in `src/app.ts`:
- `/api/admin`
- `/api/cars`
- `/api/customers`
- `/api/tasks`
- `/api/finance`
- `/api/loans`
- `/api/owner-approvals`
- `/api/showroom-partnerships`
- `/api/crm`
- `/api/whatsapp`
- `/api/discovery`
- `/api/scrape`
- `/api/charging`
- `/api/settings`
- `/api/categories`
- `/api/leads`

Most sensitive routes use `requireAdmin` or employee-aware session checks. Public routes are limited to catalog, charging, leads submission, and health.

## Authorization architecture

`src/middleware/require-admin.ts` now supports:
- Owner sessions.
- Employee sessions with `employeeId`, `employeeRole`, and `authVersion`.
- Suspended employee invalidation.
- Route-prefix permission mapping for customers, leads, CRM, tasks, finance, reports, and WhatsApp.

Limitation: the permission mapping is centralized and must be updated for every new protected route.

## Financial integrity

The finance module supports commission cases, expected/received commission, showroom partner share, referrer reward, receipts, and payouts. Business rules require owner-approved terms and separate tracking of expected versus received funds.

Remaining work:
- Dedicated end-to-end financial integrity tests.
- Duplicate receipt/payout prevention verification.
- Overpayment prevention verification.
- Currency and rounding verification.

## PostgreSQL status

Real PostgreSQL verification is still blocked. A disposable PostgreSQL instance could not be installed in this environment. The previous pg-mem result is not a substitute.

## Tests run

- Full Vitest suite: 38 files, 685 tests passed.
- TypeScript check: passed.
- Production build: passed.

## Changes made

No code changes were made in this phase.

## Remaining vulnerabilities and risks

1. High — Permission mapping could miss new routes.
2. High — Real PostgreSQL verification incomplete.
3. Medium — Financial integrity end-to-end tests incomplete.
4. Medium — Employee access matrix not fully tested against every endpoint.
5. Medium — WhatsApp external service not verified.

## Production readiness

The project remains **not production-ready**.
