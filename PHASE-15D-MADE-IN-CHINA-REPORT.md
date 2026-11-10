# PHASE 15D — MADE-IN-CHINA LIVE SCRAPER REPORT

## Scan result
- Source URL: https://zhaoqincar.en.made-in-china.com/product/RgxrSmvCHUVy/China-Dongfeng-Nammi-06-Model-Year-2025-471-Ultra-Pure-Electric-5-Seat-Compact-SUV.html
- Scan date: 2026-11-10
- Result: 1 vehicle extracted
- Site name: Made-in-China.com

## Fields extracted
- Title: Dongfeng Nammi 06, Model Year 2025, 471 Ultra, Pure Electric 5-Seat Compact SUV
- Brand: Handan Zhaoqin Technology Co., Ltd. (supplier, not vehicle make)
- Price: 15300 USD
- Currency: USD (preserved, not converted)
- Fuel: Electric
- Transmission: Auto
- Images: main image plus 11 gallery images
- Description: extracted, but truncated in the scan output
- Source URL: preserved

## Fields not extracted or incorrect
- Make is incorrectly the supplier name, not Dongfeng.
- Model year was not extracted as a separate field.
- Trim/model number "471 Ultra" is only present in the title.
- Mileage: unknown / not provided.
- Body style: not extracted as a separate field, although "SUV" appears in the title.
- Seats: not extracted.
- Condition: not extracted.
- Steering: not extracted.
- Dimensions: not extracted.
- Gallery includes supplier promotional images and a tracking pixel.
- No explicit range value was extracted; "471 Ultra" was not interpreted as range.

## Data integrity
- Price and currency were preserved as USD.
- No price was invented.
- Missing fields remain empty/unknown.
- "471 Ultra" was not converted to a range.
- Related/promotional images were not fully filtered; some non-vehicle images appear in the gallery.

## Import test
No import was performed. The scan result was reviewed first, as required.

## Live versus synthetic
This is a live-source verification. It is separate from synthetic fixture tests.

## Assessment
Status: Partially Verified

The page is reachable and the scraper extracts a vehicle with a preserved USD price, electric fuel type, transmission, description, and images. However, the source is a B2B marketplace product page, not a vehicle-listing detail page, so important vehicle attributes are embedded in free text and the gallery includes supplier promotional images and tracking assets. A dedicated adapter would improve extraction quality if this source is to be used regularly.
