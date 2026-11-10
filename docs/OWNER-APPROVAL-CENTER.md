# Owner Approval Center

## Purpose
A consolidated, owner-only review queue. This is a read model over the existing Customer 360, Finance, Showroom Referral and Loan records; it does not duplicate those domain tables or make decisions automatically.

## API
- `GET /api/owner-approvals` — admin-session protected and additionally checks `session.isAdmin`.
- Customer source and showroom-help decisions are written through `PATCH /api/customers/:id/owner-approval`.
- Commission sharing terms are written through `PATCH /api/finance/cases/:id/owner-approval`.

## Queue contents
- Customers whose source is pending or whose showroom-help decision has not been recorded.
- Commission cases awaiting owner approval of showroom/referrer terms.
- Recent accepted / visit-confirmed / purchase-confirmed showroom referral milestones (visibility only).
- Recent approved / rejected / disbursed bank-loan decisions (visibility only).

## Important behavior
- The queue does not infer a referrer from WhatsApp text or employee notes.
- The owner must explicitly approve/reject customer source and decide whether showroom assistance is required.
- A referral cannot be sent until source approval and showroom-help approval are present.
- Commission terms remain pending until the owner approves them; receipts are blocked before approval.
- Referral and loan sections are informational at this stage; they do not independently approve a purchase, loan or payout.

## Verification
- `node --check public/admin/admin.js` passed.
- Required Owner Approval Center HTML IDs were checked.
- `tsc --noEmit` could not run because this sanitized workspace does not have `@types/node` installed. Full build and Vitest remain unverified.
