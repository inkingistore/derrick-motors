# DISCOVERY-NAVIGATION-FIX-REPORT

## Root cause
The EV Catalogue & Imports view and its navigation item had been removed from `public/admin/index.html` during the earlier simplification. The backend Discovery APIs and `initDiscovery()` remained intact, but there was no visible UI entry point. The import success message referenced `/admin/discovery?status=DISCOVERED`, which is not a dedicated page route; the admin uses hash routing (`#/catalogue`).

## Files changed
- `public/admin/index.html`
  - Restored the EV Catalogue & Imports view section.
  - Added a visible navigation item under Vehicles & Showrooms.
- `public/admin/admin.js`
  - Restored the `catalogue` entry in the `VIEWS` map.

## Verification
- `pages.test.ts`: 9 passed.
- `crm-ui.test.ts`: 45 passed.
- `tsc --noEmit`: passed.
- `npm run build`: passed.

## Remaining notes
- The import success message still references `/admin/discovery?status=DISCOVERED`; the working UI route is `#/catalogue`.
- Existing Discovery drafts and review actions remain available through the restored view.
- No production database changes, commit, push, or deploy were performed.
