# PHASE 15 — SCRAPER STABILIZATION REPORT

## 1. Scraper architecture map

The scraper implementation is in `src/services/scraper.ts`. It supports:
- JSON-LD vehicle/product extraction.
- Embedded JSON extraction (`__NEXT_DATA__`, `__NUXT__`, initial/preloaded state, application/json scripts).
- Next.js App Router `self.__next_f` flight payload extraction.
- HTML card/grid extraction.
- Detail-page image collection, including JSON-LD, gallery containers, `img`, `srcset`, `source`, and background images.
- Cookie-challenge handling via `src/lib/bot-cookie.ts`.
- SSRF/robots guards via `src/lib/fetch-html.ts`.

Routes:
- `POST /api/scrape/scan` (`src/routes/scrape.ts`) scans a URL and returns candidates.
- `POST /api/scrape/import` imports selected candidates through Discovery.
- `GET /api/scrape/sites`, `POST /api/scrape/sites/backfill` manage scraped-site history.

## 2. Supported websites and source adapters

The scraper is generic rather than site-specific. It has been verified against:
- auto24.rw (Next.js App Router).
- Generic JSON-LD and embedded-JSON sites.
- Cookie-challenge sites handled by the generic bot-cookie solver.

No site-specific handlers are required.

## 3. Initial defects discovered

- Five scraper test files depend on external fixture files under `os.tmpdir()/opencode/fixtures`.
- Those fixtures are not committed and are not present in the current environment.
- Scraper image downloads depend on `DISCOVERY_ALLOW_IMAGE_DOWNLOAD`, which defaults to false.
- Manual scrape imports were previously blocked by disabled source state and host allow-list restrictions; these were corrected in earlier phases.

## 4. Missing fixture investigation

Missing fixtures:
- `detail-with-related.html`
- `detail-nested-mainentity.html`
- `listing.html`
- `detail.html`
- `next-data.html`
- `page1.html`
- `page2.html`
- `listing-grid.html`

They are not present in the repository or the local filesystem. They were created in an earlier OpenCode session under a temporary directory and were not committed. No original captured HTML is available.

Because the original fixtures cannot be recovered, synthetic fixtures were not fabricated. The existing tests cannot run without their inputs.

## 5. Files modified

No files were modified during this audit pass.

Previously related fixes remain in the repository:
- `src/services/scraper.ts`
- `src/lib/next-flight.ts`
- `src/lib/image-url.ts`
- `src/routes/scrape.ts`
- `src/services/discovery/structured.ts`
- `src/services/discovery/images.ts`

## 6. Extraction and normalization improvements

Already implemented and verified:
- Next.js App Router flight data extraction.
- Relative image path repair using page-rendered absolute URLs.
- Currency detection without defaulting unknown values to RWF.
- Cookie-challenge handling.
- Mileage, fuel, transmission, body, and currency normalization.
- Parallel image download with bounded batches.

## 7. Security findings

- SSRF and robots guards exist in `src/lib/fetch-html.ts`.
- Cookie solving is sandboxed in `src/lib/bot-cookie.ts`.
- No credentials are logged.
- User-provided URLs are validated before fetching.
- Image downloads are size- and format-limited.

Remaining risk:
- Live-source behavior depends on third-party sites and may change without notice.

## 8. Tests added and repaired

No tests were modified in this pass.

Existing tests:
- `scraper-next.test.ts` verifies Next.js App Router extraction through `scanCarUrl`.
- `discovery-structured.test.ts` verifies flight-data extraction and image repair.

The five fixture-dependent scraper tests remain unrunnable in this environment.

## 9. Exact test and build results

- `npm run test`: 38 files, 5 failed, 33 passed, 678 tests passed.
- Failed files: `scrape-route`, `scraper-detail`, `scraper-e2e`, `scraper-embedded`, `scraper-listing`.
- `npx tsc --noEmit`: passed.
- `npm run build`: passed.

## 10. Live-source verification results

The auto24.rw URL was verified successfully in earlier work:
- One BEV returned.
- Price: 35,000,000 RWF.
- Mileage: 2 km.
- Transmission: automatic.
- Fuel: electric.
- Body: SUV.
- Images: 17 stored.

No new live-source verification was performed in this pass.

## 11. Remaining limitations

- Five scraper test files cannot run without their original fixture files.
- Live-source behavior can change and is not covered by deterministic tests.
- Image download depends on network access and source availability.
- Some scraper tests are environment-dependent and should eventually be converted to committed synthetic fixtures.

## 12. Recommended future improvements

1. Commit small synthetic fixtures under `src/tests/fixtures` for deterministic parser tests.
2. Convert environment-dependent tests to use inline or committed fixtures.
3. Add mocked HTTP tests for timeout, redirect, and error handling.
4. Add live-source smoke tests that are opt-in and not part of the default suite.
5. Document fixture regeneration procedures.

## Definition of done status

- The five previously failing scraper test files are **not** currently runnable.
- TypeScript and production build pass.
- Scraper extraction is covered by some deterministic tests, but not the five fixture-dependent files.
- Existing API consumers remain compatible.
- Security risks were reviewed.
- No production changes were made.

The five test files remain blocked by missing original fixture files, not by an identified application defect.
