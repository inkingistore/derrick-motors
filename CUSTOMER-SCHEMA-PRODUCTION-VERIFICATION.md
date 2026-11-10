# CUSTOMER-SCHEMA-PRODUCTION-VERIFICATION

## Exact deployed commit
The current local repository is at commit `8c0a587cf30fe410dfe50af3f0389f2fb95764d9` (`feat: add WhatsApp conversation thread, reply composer and handling controls`). This commit includes `ensureCustomerSchema()` in `src/app.ts`.

## Initialization sequence
`src/app.ts` registers:
1. `ensureCrmSchema()`
2. `ensureCustomerSchema()`
3. `ensureEmployeeSchema()`
4. `ensureWorkSchema()`
5. `ensureWhatsAppSchema()`

`ensureCustomerSchema()` runs `CUSTOMER_DDL` and `CUSTOMER_ADDITIONS` through `sql.addInit`, so it should create `customers` and `customer_leads` before the first query.

## Exact failing request
Production request evidence was not available in this environment. The reported error is:

`relation "customers" does not exist`

The current frontend AI Tools screen calls `/api/scrape/scan` and `/api/scrape/import`, neither of which queries `customers`. Other admin views and reports call `/api/customers`. The deployed frontend may be an older build or the request may originate from a view loaded after the scan attempt.

The safest assumption is that a request to `/api/customers` or a route joining `customers` failed because the table is absent in production.

## Schema verification evidence
No production database access was available. The production schema was not inspected and no DDL was executed against production.

Local verification shows:
- `CUSTOMER_DDL` creates `customers` and `customer_leads`.
- `CUSTOMER_ADDITIONS` is additive.
- `ensureCustomerSchema()` is registered in `src/app.ts`.
- The application build and tests pass locally.

## Root cause
The production database likely does not contain the `customers` table. This can happen if:
- The deployed application is running an older commit that did not register `ensureCustomerSchema()`.
- The schema initialization did not complete successfully.
- The production database was created before customer support was added and has not been migrated.

## Safest corrective action
1. Confirm the exact deployed commit and its startup logs.
2. Verify the production database schema read-only.
3. If `customers` is missing, run the additive `CUSTOMER_DDL` and `CUSTOMER_ADDITIONS` in a controlled migration.
4. Ensure CRM schema is initialized first because `activity_events` is shared.
5. Re-run smoke tests for `/api/customers`, reports, finance, and loans.

## Production action requiring owner approval
- Run additive schema initialization against production Supabase.
- Verify `/api/customers` returns successfully after initialization.
- Verify reports and finance views do not return missing-table errors.
- Re-run smoke tests after migration.
