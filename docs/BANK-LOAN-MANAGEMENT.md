# Bank Loan Management

## Scope

Loan applications are separate from commission cases and from vehicle purchase confirmation. A bank approval is not evidence that a vehicle was purchased; disbursement is also recorded as a distinct loan status.

## Data model

- `loan_applications`: customer, vehicle, bank/contact, requested amount, deposit, term, status, bank decision fields, follow-up date, assigned employee and internal notes.
- `loan_documents`: document type, private bucket-relative storage key, status and received timestamp. The table stores metadata only; document bytes must be kept in private object storage, never in a public web directory.

## Statuses

`draft`, `submitted`, `under_review`, `approved`, `rejected`, `disbursed`, `withdrawn`.

`approved`, `rejected` and `disbursed` transitions are owner-only. An approval requires an approved amount; a rejection requires a reason. All status transitions are appended to the shared activity history.

## Access control

The initial loan routes are owner-only, even though the general admin middleware also admits employees. This is deliberate: employee-level loan visibility and assignment scoping must be implemented and tested before exposing bank and document information to staff.

## Safety notes

- Do not store uploaded document bytes in SQLite/Postgres or the public static directory.
- Use a private storage bucket and issue short-lived signed URLs only after authorization.
- Do not treat a loan approval as a completed sale or create commission receipts automatically.
- Keep customer consent and bank document retention requirements in mind before production rollout.
