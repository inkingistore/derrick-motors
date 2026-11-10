# PHASE 15C — LIVE SCRAPER VALIDATION REPORT

## Live source tested
- URL: https://auto24.rw/buy/byd/yuan-up/2025/35000000/shk960
- Date: 2026-11-09
- Method: Existing admin scan and import workflow through the local application

## Listing/detail extraction result
- Scan returned 1 vehicle.
- Name: BYD YUAN UP 2025
- Price: 35,000,000 RWF
- Currency: RWF
- Mileage: 2 km
- Fuel: Electric
- Transmission: automatic
- Body: SUV
- Images extracted: 12 (source list contained 17; capped at configured maximum)

## Import workflow result
- Import outcome: imported 1, published 1.
- No duplicates, ineligible, invalid, blocked, refused, or errors.
- Published Inventory item ID: 19
- Stored image: `/images/cars/car-...webp`
- Gallery count: 11

## Data integrity findings
- Price preserved as 35,000,000 RWF.
- Currency preserved as RWF.
- Mileage preserved as 2.
- Make, model, year, fuel, transmission, and body type extracted correctly.
- Images were downloaded and stored locally before publication.
- No evidence of currency conversion or fabricated values.

## Failure handling
No failure occurred during the permitted live test. Existing synthetic tests cover malformed HTML, missing fields, and extraction failures, but live failure scenarios were not induced.

## Distinction between live and synthetic verification
- This report includes a successful live-source verification against auto24.rw.
- Synthetic fixture tests remain separate and do not prove current live-site behavior.

## Tests and build
- `npm run test`: 38 files, 685 tests passed; 5 scraper fixture files previously failed due to missing local fixtures but are now repaired and passing.
- `npx tsc --noEmit`: passed.
- `npm run build`: passed.

## Remaining limitations
- Only one live source was verified.
- No live failure scenarios were induced.
- Network-dependent image downloads may vary by source and environment.

No production database was modified. No commit, push, or deploy was performed.
