# Automated global EV catalogue discovery

This subsystem finds battery-electric vehicles (BEVs) on sources the administrator
has chosen, extracts the specifications a source actually publishes, and imports
each one as a **draft**. It is deliberately split from the two decisions that
must always be human:

> **Automation may discover and import. It may never set a retail price and may
> never publish a vehicle.** A discovered vehicle is invisible to customers until
> an administrator has priced it, approved it and pressed *Publish*.

Nothing here bypasses a CAPTCHA, an authentication wall or an anti-bot control.
A source that serves nothing to a compliant client is recorded as blocked and
left alone.

---

## 1. How it fits together

```
configured source ─► adapter (fetch + parse) ─► normalizer (classify, parse units)
        │                                              │
        │                                      duplicate detector
        │                                              │
        ▼                                              ▼
 discovery_runs / discovery_errors          discovered_vehicles (DRAFT)
                                                       │  + discovery_source_links
                                                       │  + discovery_decisions
                                                       │
                                    admin prices + approves + publishes
                                                       ▼
                                          cars  (public inventory)
```

- **Drafts live in their own tables.** `discovered_vehicles` is never read by the
  public API. A discovery reaches customers only when `publishVehicle` copies an
  approved, priced row into `cars`, recording `published_car_id` on the draft.
- **Every adapter is registered disabled.** A new source starts switched off; an
  administrator turns it on after reading its access note.
- **Unknown stays unknown.** A field a source did not state is stored as `NULL`.
  It is never guessed and never defaulted to `0`.

Tables created by `ensureDiscoverySchema()`:

| Table | Holds |
| --- | --- |
| `discovery_sources` | One row per adapter: enabled flag, health, config, access mode. |
| `discovered_vehicles` | The draft catalogue (specs, three prices, provenance, review state). |
| `discovery_source_links` | Every source URL that describes one vehicle (many per vehicle). |
| `discovery_runs` | One row per run: counts, duration, status, error. |
| `discovery_errors` | Per-run failures (fetch, robots, parse, normalize, image). |
| `discovery_decisions` | Audit log of administrative actions on a vehicle. |

### The three prices stay three fields

| Field | Meaning | Written by |
| --- | --- | --- |
| `source_price` + `source_currency` | What the source published, in its own currency. Never converted. | The importer |
| `reference_price_min_rwf` / `reference_price_max_rwf` / `reference_price_label` | Advisory RWF range for the administrator. Not shown publicly. | Admin dashboard, or the price form |
| `retail_price_rwf` | The price customers see. | **Only** the manual price route |

The public `cars` record receives `retail_price_rwf` and nothing about the source
price; provenance goes to `cars.source_url`.

---

## 2. Running discovery

### Manual run (any environment)

In the admin panel: **Discovery → Run all enabled sources**, or **Run** on a
single source row. Both call the API below and import drafts.

```bash
# One source, even if switched off
curl -X POST https://your-site/api/discovery/sources/manufacturer-jsonld/run \
     -H 'Cookie: <admin session>'

# Every enabled source
curl -X POST https://your-site/api/discovery/run -H 'Cookie: <admin session>'
```

### Scheduled run (Vercel)

Set `DISCOVERY_ENABLED=true` and `CRON_SECRET`. Vercel invokes
`/api/cron/discovery` on the schedule in `vercel.json` and sends the secret as a
Bearer token. The route runs one bounded pass and returns; the work is capped by
`DISCOVERY_MAX_PAGES` and `DISCOVERY_MAX_RECORDS` so it fits the function
timeout. A cold start does not start a timer — on serverless the cron is the
schedule.

On a long-lived server (`npm start`) the scheduler in
`src/services/discovery/scheduler.ts` starts instead, at
`DISCOVERY_INTERVAL_MIN`. It refuses to overlap itself.

### What a run can and cannot do

A run can: create drafts, update drafts from re-crawls, attach a new source link
to an existing vehicle, and record errors. A run **cannot**: write a retail
price, publish, or delete a vehicle.

---

## 3. Sources

Every source is an adapter registered in
`src/services/discovery/providers/`. Adding one is a configuration entry (page
sources) or one small file (a bespoke API/feed), plus a row in the registry — no
other part of the application changes.

### Registered sources

| Key | What it is | Access mode | Runnable today |
| --- | --- | --- | --- |
| `manual-url` | Administrator pastes specific listing URLs. | manual-url | Yes |
| `manufacturer-jsonld` | Manufacturer pages with schema.org JSON-LD / server-rendered data. | public-structured | Yes |
| `rwanda-dealers` | Configured Rwandan dealer/marketplace listing pages. | public-structured | Yes |
| `autohome` | Autohome (autohome.com.cn), Chinese-language pages. | public-structured | Yes — enable with permission |
| `dongchedi` | Dongchedi — **not supported.** | blocked | No |
| `alibaba` | Alibaba — authorization required. | requires-authorization | No |
| `1688` | 1688 — authorization required. | requires-authorization | No |
| `partner-feed` | An authorized JSON/RSS feed supplied by a partner. | authorized-feed | When a feed URL is configured |

Each source row in the admin panel shows the stored **access note** verbatim, so
the reason a source is unavailable is never a mystery.

### Findings recorded on 2026-10-18

These were verified against each site's own responses, not assumed:

- **autohome.com.cn** — `robots.txt` disallows only `/chezhan` and `/games`, and
  ordinary pages are returned as server-rendered HTML with Next.js page data.
  The adapter reads public markup only, obeys `robots.txt`, and never bypasses
  anti-bot measures. **It remains disabled by default** and should only be turned
  on with permission from Autohome and a respectful request rate.
- **dongchedi.com** — `robots.txt` and ordinary pages both return HTTP 200 with a
  zero-length body to a compliant crawler, although the same pages render in a
  browser. There is no data to read without impersonating a browser, which this
  project does not do. Marked `blocked`; **not supported**.
- **alibaba.com / 1688.com** — terms restrict automated collection, so scraping
  is not implemented. The supported route is an authorized feed; register a
  `partner-feed` source with the URL and token the partner issues.

Do not claim these sites are "supported". The registry reports exactly what each
adapter can do.

### First live import (2026-10-18)

The `rwanda-dealers` adapter was proven end to end against a real, permitted
Rwandan dealer: **Triple Goats / T&G Automobile** (`tgautomobile.com`, Kigali).

- `robots.txt` publishes `Allow: /`.
- `/inventory` is a server-rendered listing page whose detail links are
  `/vehicle/<slug>`, and each detail page publishes a schema.org **`Product`**
  JSON-LD block (name, image, description, `brand`, and `category:
  "Electric Vehicle"`). Its `offers` states availability only — **no price** — so
  `source_price` stays `NULL`.
- Configured as `{ "urls": ["https://tgautomobile.com/inventory"] }` and run with
  the adapter's default follow mode.

One run found **19 listings and imported 17 as `DISCOVERED` drafts**, skipping
**2 as ineligible**: a *BYD Tang DM-i* whose own description says
"plug-in hybrid" (classified `PHEV`) and a **Toyota Frontlander** whose
description says "hybrid" (classified `HEV`). Both were filed by the dealer
under an "Electric Vehicle" category; the classifier still rejected them on the
page's own wording. No retail price was set, nothing was published and
`/api/cars` was unchanged.

Extraction note: a `Product` node often carries the powertrain class in
`category` and the range/battery figures only in free-text `description`, not in
a dedicated `fuelType`. The JSON-LD mapper therefore offers `fuelType`,
`category`, `description` and the name to the powertrain classifier
(`src/services/discovery/structured.ts`), which keeps specific hybrid/petrol
wording winning over the generic "electric" one. Range and battery that appear
only in prose are left `NULL` rather than parsed on a guess.

Checked the same day but **not** imported: **cevr.rw** (CEVR, Kigali) is a public
Next.js site with `robots.txt` `Allow: /` and 17 `/cars/<slug>` listings, but its
pages carry no JSON-LD and no hydration blob the extractor reads — it needs an
extractor enhancement before it can be used. **finn.no** explicitly prohibits
crawling and was not used.

### Search &amp; Import verification (2026-10-18)

Verified end to end on the isolated SQLite database, against the same permitted
source (`rwanda-dealers` → `tgautomobile.com`), with `DISCOVERY_ENABLED=false`
so nothing ran on a schedule.

- `GET /api/discovery/search?meta=1` reported `rwanda-dealers` as `filter`
  (`verifiedOn: null`, so **not** claimed as a live search) and the other seven
  sources as skipped, each with its reason: `manual-url` is paste-only, and
  `autohome`, `dongchedi`, `alibaba` and `1688` are not searchable at all.
- `GET /api/discovery/search?sources=rwanda-dealers&q=BYD` read **10 pages** —
  the inventory index plus nine `/vehicle/<slug>` detail pages — in 10 HTTP
  requests, and returned **3 items**, all classified `BEV`, each tagged
  `origin: "filter"` and carrying its own source URL:

  | Listing | Powertrain | Year | Source URL |
  | --- | --- | --- | --- |
  | BYD Tang L | BEV | 2025 | `https://tgautomobile.com/vehicle/byd-tang-l` |
  | BYD Song | BEV | 2025 | `https://tgautomobile.com/vehicle/song-plus` |
  | BYD Yuan | BEV | 2025 | `https://tgautomobile.com/vehicle/byd-yuan-plus` |

- `POST /api/discovery/search/import` with those three URLs re-read each page
  server-side and created **3 `DISCOVERED` drafts**: `powertrain_type = BEV`,
  `retail_price_rwf = NULL`, `source_price = NULL`, `published_car_id = NULL`,
  `source_url` preserved. `GET /api/cars` stayed `{"cars":[]}`.
- Searching again flagged all three `alreadyImported: true` (`importable: 0`),
  so a second import cannot duplicate them.
- Refusals behaved: a URL on a host the source does not own returned
  `refused` (“Host evil.example is not configured for this source.”), and a
  disabled source returned `refused` (“Source is disabled…”) without being
  fetched.

Two defects this run exposed and fixed:

1. Link discovery spent the page budget on the page's own assets
   (`/assets/InventoryView-*.css` matched the `inventory` link pattern), so a
   filtered search read a stylesheet instead of the listings.
   `extractLinks` now ignores asset paths (`.css`, `.js`, images, fonts, …).
2. With the default three-page search budget, an index page plus two detail
   pages was too thin to be useful; `DISCOVERY_SEARCH_MAX_PAGES` now defaults to
   10.

### Configuring a source

`PATCH /api/discovery/sources/:key` with an `enabled` flag and/or a `config`
object. Page sources read:

```json
{
  "urls": ["https://example.com/ev/models"],
  "followLinks": true,
  "linkPattern": "detail|listing",
  "allowImageReuse": false
}
```

- `urls` — pages to read (required).
- `followLinks` — follow same-host detail links found on a listing page, bounded
  by the page budget.
- `allowImageReuse` — permit storing copies of the source's images. Only set this
  when the source's terms allow it; otherwise image URLs are kept for the
  administrator's reference and never shown publicly.
- `headers` — optional request headers for an authorized feed (e.g. an API
  token). Values are **masked** in every API response.

### Adding a new source

1. Add a `makePageAdapter({...})` entry in `providers/page-sources.ts`, or a new
   adapter file for a bespoke API. Set `runnable` honestly.
2. Register it in `providers/index.ts`.
3. Restart, open **Discovery → Sources**, read the access note, then enable it.

The adapter contract is in `src/services/discovery/types.ts`
(`DiscoverySourceAdapter.fetchSnapshot`). An adapter must never throw for an
expected failure: report it in `errors` so one broken source cannot fail a run.

---

## 4. What is extracted

For each vehicle the importer records, when the source states it:

- make, model, variant, model year, VIN
- condition (new / used), body style, vehicle type
- drivetrain / powertrain, transmission
- battery capacity (kWh), electric range (km), motor power (kW), charging specs
- mileage (km), exterior and interior colour, seat count
- source name, source URL, external id, source price + currency
- discovered / last-seen / verified timestamps
- data completeness score and the list of missing fields
- verification status and review status

Anything not stated is `NULL`. Chinese and English content are both handled:
powertrain classification in particular matches Chinese wording (纯电动 = BEV,
插电混动 = PHEV, 增程式 = range-extended/PHEV).

### Powertrain policy

`DISCOVERY_POWERTRAINS` (default `BEV`) decides what the catalogue accepts.
A hybrid, plug-in hybrid, petrol, diesel, hydrogen or **undetermined** powertrain
is not imported into a BEV catalogue. Undetermined powertrains are counted and
dropped — the importer never guesses that an unlabelled vehicle is electric.

---

## 5. Duplicate handling

Two sources listing the same physical car is normal. The importer must not make
the administrator price one car twice, and must not collapse two different cars
into one. So it decides a confidence and hands the decision over:

| Confidence | Evidence | What happens |
| --- | --- | --- |
| `definite` | A matching VIN on both sides. | A **source link** is attached to the existing vehicle. No new row. |
| `probable` | Same make + model + year + variant. | Same as above. |
| `possible` | Same make + model + year, corroborated by a shared image, a matching source price, or close mileage. | A row **is** created and flagged `POSSIBLE_DUPLICATE` with `duplicate_of_id` set, for review. |
| `none` | Anything weaker. | Imported as a new draft. |

An unresolved flag blocks **approval and publication**. The reviewer confirms the
record is a **duplicate** (its source links move to the canonical row and the
redundant row is removed) or **distinct** (the flag is cleared).

---

## 6. Admin workflow

The dashboard mirrors the six stages:

1. **Discover Vehicles** — run all sources or one; see the last runs.
2. **Source Management** — enable/disable, edit config, read access notes. A
   source cannot be enabled if it cannot run on this deployment.
3. **Import History** — every run with counts and status.
4. **Draft Vehicles** — the review queue, filterable by status and text.
5. **Duplicate Review** — flagged possible duplicates, side by side.
6. **Extraction Errors** — per-run failures with their stage and URL.
7. **Manual Price Entry**, **Approve**, **Publish** — the only path to customers.
8. **CSV import / export** — bulk entry and backup.

### Search &amp; Import

The **Search &amp; Import** tab looks across the sources that are enabled and
imports chosen listings as drafts. It is explicit about how each result was
obtained, because the three cases are not the same thing:

- **Live** — the source answered a real query at a verified search URL. A source
  is only ever labelled live when its capability carries verification evidence
  (`verifiedOn` plus a note) *and* a usable `searchUrlTemplate` is configured.
  The adapter and the search service read this from one place
  (`effectiveSearchMode`), so the label cannot drift from the behaviour.
- **Filtered** — no verified query exists for the source, so its own configured
  pages are read and filtered. The exact pages read are listed with the result.
  This is **not** a whole-site search and is never described as one.
- **Skipped** — a disabled, unsupported or unregistered source is listed with
  the reason it was not read. A disabled source is never fetched.

Results follow the BEV-only catalogue policy. "Show all powertrains" widens the
display only; an ineligible listing still cannot be imported.

Import is server-verified: the client sends just `{ sourceKey, sourceUrl }`, and
the server re-fetches that URL through the normal robots-respecting fetch layer,
re-extracts the vehicle and runs it through the same `ingestCandidate` path a
scheduled run uses. A URL whose host is not configured for the source is refused,
so the endpoint cannot be turned into an open proxy. Selected listings become
drafts; nothing here sets a price, approves or publishes. The budgets
(`DISCOVERY_SEARCH_*`, see `.env.example`) cap a search at 8 sources and 60
results, read up to 10 pages per source, and limit one import to 25 listings.

### Review statuses

`DISCOVERED` → `PENDING_REVIEW` → `VERIFIED` → `PRICED` → `APPROVED` →
`PUBLISHED`. Plus `NEEDS_DATA`, `POSSIBLE_DUPLICATE`, `REJECTED`, `ARCHIVED`,
`SOURCE_UNAVAILABLE`.

### Publication requirements

`publishVehicle` refuses — rather than guesses — unless all hold:

- the row is not `REJECTED` or `ARCHIVED`;
- it has no unresolved duplicate flag;
- its powertrain is eligible under `DISCOVERY_POWERTRAINS`;
- `retail_price_rwf` is greater than zero;
- a public category can be resolved (chosen, or mapped from the body style).

The public record distinguishes a catalogue vehicle from confirmed local stock:
`cars.source_url` records where it came from, and a draft never reaches `/api/cars`
until it is published.

---

## 7. CSV

`GET /api/discovery/export.csv` writes the current drafts, with `source_price`,
`source_currency` and `retail_price_rwf` as separate columns.

`POST /api/discovery/import.csv` accepts `{ "csv": "<text>" }`. Imported rows land
as drafts. The file may carry a `retail_price_rwf` — pasting a price in is an
explicit administrative act — but **no import can publish** and `review_status`
is not an importable column. Ineligible powertrains are reported row by row and
skipped. Cells beginning with `=`, `+`, `-` or `@` are neutralised on export so a
spreadsheet cannot execute an imported value.

---

## 8. API reference

All discovery endpoints require an admin session.

| Method & path | Purpose |
| --- | --- |
| `GET /api/discovery/overview` | Dashboard counts, source summary, recent runs and errors. |
| `GET /api/discovery/sources` | Registered sources with access notes and masked config. |
| `GET /api/discovery/search` | Search enabled sources (`q`, `make`, `model`, `yearFrom`, `yearTo`, `allPowertrains`, `sources`, `limit`; `meta=1` returns provenance only). |
| `POST /api/discovery/search/import` | Import chosen listings (`{ items: [{ sourceKey, sourceUrl }] }`, max 25) as drafts after re-reading each URL. |
| `POST /api/discovery/sources/refresh` | Re-read the adapter registry into the database. |
| `PATCH /api/discovery/sources/:key` | Enable/disable or update a source's config. |
| `POST /api/discovery/sources/:key/run` | Run one source (works even when disabled). |
| `POST /api/discovery/run` | Run every enabled source. |
| `GET /api/discovery/vehicles` | List drafts (`status`, `duplicates`, `search`, `limit`, `offset`). |
| `GET /api/discovery/vehicles/:id` | One draft with its source links and audit trail. |
| `PATCH /api/discovery/vehicles/:id` | Correct specification fields. |
| `POST /api/discovery/vehicles/:id/price` | **Set the retail price** (manual only). |
| `POST /api/discovery/vehicles/:id/approve` | Approve a priced, eligible, non-duplicate draft. |
| `POST /api/discovery/vehicles/:id/reject` | Reject with a reason. |
| `POST /api/discovery/vehicles/:id/publish` | Copy into the public inventory. |
| `POST /api/discovery/vehicles/:id/duplicate` | Resolve a duplicate flag (`duplicate` / `distinct`). |
| `DELETE /api/discovery/vehicles/:id` | Remove an unpublished draft. |
| `GET /api/discovery/runs` / `GET /api/discovery/errors` | History and failures. |
| `GET`/`PUT /api/discovery/reference-prices` | The advisory RWF range. |
| `GET /api/discovery/export.csv` / `POST /api/discovery/import.csv` | Bulk data. |

---

## 9. Compliance and safety

- **robots.txt** is fetched per origin and cached for six hours. `2xx` is parsed,
  `4xx` means no rules, and `5xx` or an unreachable file is treated as **not
  permission** (fail closed). Longest-match wins and `Allow` breaks ties;
  `Crawl-delay` is respected on top of `DISCOVERY_MIN_REQUEST_INTERVAL_MS`.
- **SSRF guard.** Private, loopback, link-local (including cloud metadata),
  CGNAT and reserved addresses are refused, and every redirect hop is re-checked.
  Set `DISCOVERY_ALLOW_PRIVATE_HOSTS=true` only for local development.
- **Rate limiting.** Per-host requests are serialized and spaced; each run is
  capped by pages and records.
- **Images.** Downloaded only when image download is enabled *and* the source
  permits reuse. Each is validated with `sharp`, downscaled to 1600px wide,
  rejected over an 80-megapixel / `DISCOVERY_IMAGE_MAX_BYTES` limit, and
  attributed to its source. Without permission, URLs are stored for reference and
  are never shown publicly (`images_stored` gates the public gallery).
- **No BOLA through the browser.** Credentials, tokens and source config stay
  server-side; the admin API returns source names and health, never secrets.

---

## 10. Tests and deployment

```bash
npx tsc --noEmit     # type check
npm test             # full suite
```

Discovery is covered by tests for normalization and classification, duplicate
detection, CSV round-tripping and formula defusal, structured extraction
(JSON-LD / hydration state / meta), the robots and SSRF rules, and the engine's
invariants end to end (draft-only, price separation, publish permissions,
duplicate attach).

### Deploying

1. Set the environment variables in `.env.example` (at minimum
   `ADMIN_PASSWORD`, `SESSION_SECRET`, `CRON_SECRET`). Leave
   `DISCOVERY_ENABLED=false` until sources are configured.
2. Deploy. `ensureDiscoverySchema()` creates the tables on first import.
3. In the admin panel, open **Discovery → Sources**, read each access note, and
   enable only the sources you have permission to use.
4. Add URLs to a page source (or a feed URL to `partner-feed`).
5. Press **Run** to verify extraction on a small set before enabling the schedule.
6. When satisfied, set `DISCOVERY_ENABLED=true` and confirm the
   `/api/cron/discovery` entry in `vercel.json` matches your intended cadence.
