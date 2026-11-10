# Showroom partnerships and customer referrals

## Data model

- `dealers` remains the canonical showroom record (identity, contacts, location and dealer status).
- `showroom_partnerships` stores the separate commercial relationship for a dealer. It has a 20% default share of commission actually received. `protection_days` is nullable because the owner has not yet approved a protection period. A partial unique index allows only one pending/active/suspended agreement per dealer while retaining ended agreement history.
- `customer_referrals` records each customer handoff to a partner showroom, including a unique referral code and who sent it. It links to the existing customer, dealer and partnership records; it does not create duplicate showroom or customer records.

## Referral milestones

`sent -> accepted -> visit_confirmed -> purchase_confirmed` is the forward path. `declined` and `expired` are terminal alternatives where allowed. A visit or purchase cannot be marked confirmed without a confirmation note. This prevents a conversation about a visit or purchase from being treated as proof that it happened.

## API

All endpoints are under `/api/crm` and protected by the existing `requireAdmin` middleware:

- `GET/POST /api/crm/partnerships`
- `PATCH /api/crm/partnerships/:id/status`
- `GET/POST /api/crm/referrals`
- `PATCH /api/crm/referrals/:id/status`

No public route exposes partner, referral, customer or commercial data. The shared append-only CRM activity log records partnership and referral creation/status changes.

## Decisions still required

- Referral protection period (do not assume 30 or 60 days).
- Whether a partner share can vary from the 20% default and who can approve an exception.
- Whether the same individual may receive both showroom-partner share and referrer appreciation reward on one transaction.
- Evidence required for purchase confirmation and commission receipt before Finance Desk records payout obligations.
