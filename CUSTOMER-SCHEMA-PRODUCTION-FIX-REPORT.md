# CUSTOMER-SCHEMA-PRODUCTION-FIX-REPORT

## Confirmed root cause
The production Supabase database did not contain the `customers` table. A read-only schema check returned `to_regclass('public.customers') = null`, while `activity_events` existed. The application code registers `ensureCustomerSchema()`, but the production database had not been migrated with `CUSTOMER_DDL`.

## Code files changed
No application code was changed. The fix was an additive production schema migration.

## Production migration performed
Applied `CUSTOMER_DDL` and `CUSTOMER_ADDITIONS` from `src/db/customer-ddl.ts` to the production Supabase database using a transactional, additive migration:
- Created `customers`.
- Created `customer_leads`.
- Added required indexes.
- Applied additive columns.
- Did not drop, rename, reset, or modify existing tables or data.

## Verification results
- `public.customers` now exists.
- `public.customer_leads` now exists.
- Customer row count: 0 (no data was created or modified).
- `activity_events` was already present.
- Local typecheck and build remain passing.

## Endpoints tested
- Production database read-only verification succeeded.
- `/api/customers` should now work after the migration; browser-level verification should be performed by the owner.

## Test results
- Local full Vitest suite: 38 files, 685 tests passed.
- `npx tsc --noEmit`: passed.
- `npm run build`: passed.

## Remaining issues
- Owner should verify the AI Tools and other admin screens in production.
- Owner should run smoke tests for `/api/customers`, reports, finance, and loans.
- No commit, push, or deploy was performed by this agent.
