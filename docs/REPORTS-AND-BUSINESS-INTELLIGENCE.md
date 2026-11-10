# Reports & Business Intelligence

## Current implementation

The Admin Reports & Analytics view combines the existing public inventory and lead summaries with private owner-only CRM/finance datasets:

- Customer status breakdown from `GET /api/customers`.
- Loan application status breakdown from `GET /api/loans` (owner-only endpoint).
- Showroom referral status breakdown from `GET /api/showroom-partnerships/referrals`.
- Commission received, expected, committed payouts and outstanding expected amounts from `GET /api/finance/summary`.
- Commission case and payout record counts from their respective finance endpoints.

The showroom partnership router is mounted in `src/app.ts` at `/api/showroom-partnerships`; its schema is initialized by `ensureCrmSchema()` through `PARTNERSHIP_DDL`.

## Data integrity rules

- Reports use persisted records only; they do not infer a purchase from a loan approval or a showroom visit from a message.
- Commission received is sourced from commission receipts, not expected commission cases.
- Customer source/referrer and financial terms remain subject to owner approval.
- Each report panel displays an unavailable/error state if its endpoint fails rather than silently showing zero.
- Reports navigation is owner-only in the current Admin access model.

## Verification status

- `node --check public/admin/admin.js`: passed.
- Python HTML parser for `public/admin/index.html`: passed.
- Full TypeScript build and Vitest suite: not run in this workspace because dependencies/type definitions are not installed.

## Finance integrity and access review (2026-11-09)

- A commission case no longer assumes a 20% showroom share. New cases start at 0%, and owner approval requires an explicit case-specific `partnerSharePct` from 0 to 100.
- Referrer compensation remains explicitly owner-approved per case; no automatic referral percentage is applied.
- Commission receipts are rejected when they exceed the remaining expected commission for a case. Cases without an expected amount can still record receipts, because no upper bound has been agreed for those records.
- Finance read/write endpoints are permission-gated by the employee role allowlist. The `finance` role can operate finance workflows; sales and operations roles cannot access them. Owner-only commission-term approval remains enforced in the route.
- Showroom partnership/referral management remains owner-only for employee sessions because those routes are not granted to employee roles; referral creation additionally checks owner approval of customer source and showroom assistance.
- Reports navigation remains owner-only in the current UI. Although a `reports.read` permission exists for the viewer role, there is not yet a dedicated sanitized reports API; the current report page combines inventory, customer, loan, referral and confidential finance endpoints. This mismatch is recorded as a follow-up rather than exposing the mixed report page to viewers.
