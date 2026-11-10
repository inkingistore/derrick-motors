# CUSTOMERS-TABLE-PRODUCTION-DIAGNOSTIC

## Exact failing endpoint
The reported error is `relation "customers" does not exist`. The most likely source is a request to `/api/customers` or a route that joins the `customers` table. The scraper scan endpoint itself does not query `customers`.

Relevant code paths:
- `POST /api/scrape/scan` -> `scraper.scanCarUrl()` -> does not access `customers`.
- `POST /api/scrape/import` -> `importCandidateUrls()` -> does not access `customers`.
- `POST /api/scrape/sites/backfill` -> `db.cars.all()` and `db.scrapedSites.backfillFromCars()` -> does not access `customers`.

The frontend AI Tools screen calls `/api/cars` and `/api/scrape/*`, but other admin views and reports call `/api/customers`.

## Root cause
The `customers` table is created by `CUSTOMER_DDL` in `src/db/customer-ddl.ts` and registered through `ensureCustomerSchema()` in `src/db/customer-schema.ts`. This schema is additive and depends on the shared `activity_events` table owned by the CRM schema.

If the deployed application is running a version or database state where the customer schema was not initialized, any request to `/api/customers` or routes that join `customers` fails with `relation "customers" does not exist`.

## Relevant migration and expected schema
Expected table: `customers`
- Created by `CUSTOMER_DDL` in `src/db/customer-ddl.ts`.
- Activated through `ensureCustomerSchema()` in `src/db/customer-schema.ts`.
- Registered in `src/app.ts` alongside `ensureCrmSchema()`.

The schema is additive and does not modify `cars` or `leads`.

## Whether the scraper should depend on customers
No. The scraper should not depend on the `customers` table. The scan and import workflow only needs `cars`, `scrape_history`, and discovery tables. The error is likely triggered by a separate frontend or admin view that calls `/api/customers`, not by the scraper itself.

## Safest proposed fix
1. Confirm the deployed commit includes the customer schema activation.
2. Confirm the production database has the `customers` table.
3. If missing, run the additive customer schema initialization in a controlled migration.
4. Ensure CRM schema is initialized first because `activity_events` is shared.
5. Do not modify production data or disable customer functionality as a workaround.

## Production action requiring owner approval
- Run additive schema initialization against production Supabase.
- Verify `/api/customers` returns successfully after initialization.
- Verify reports and finance views do not return missing-table errors.
- Re-run smoke tests after migration.
