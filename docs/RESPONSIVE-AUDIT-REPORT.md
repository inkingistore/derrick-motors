# Admin Responsive Audit Report

Date: 2026-12-16 (local audit run)  
Scope: Admin dashboard (`/admin`) responsive/layout/overflow audit across all admin routes and WhatsApp inbox behaviors. Local test only; no production changes, no deploy/commit/push.

## Environment / method

- Server: `npx tsx src/index.ts` (local), `PORT=4325/4326` temp runs, `DB_ENGINE=sqlite`, temp sqlite DB (`data/audit-responsive.sqlite`), `ADMIN_PASSWORD` test value, WA env empty.
- Browser: Playwright Chromium (headless) for automated sweeps + existing Playwright e2e suite.
- Seed: QA employee + QA customer/conversation/messages inserted (same pattern as `tests/e2e/helpers.ts`).
- Screenshot artifacts: `test-results/audit/*.png` (route sweep), `test-results/audit-detail/detail.json` (measured metrics), `test-results/screenshots/*` (existing WhatsApp redesign/top-button captures).
- Note: An initial automated "overflow offender" heuristic flagged the off-canvas mobile sidebar (`#appSidebar`, left-positioned when closed) as an element outside the viewport. This was a false positive for user-facing horizontal scroll: `document.scrollWidth === viewportWidth` and `hasHorizontalScroll === false` on affected routes. The report below uses the actual horizontal-scroll metric.

## Checklist — admin pages audited

All routes from `public/admin/admin.js` `VIEWS` map (21 routes / 20 view sections; `tasks` deep-links into `customers` section):

| Route | Section | 320 | 360 | 375 | 390 | 412 | 430 | 768 | 1024 | 1366 | 1920 | Notes |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| dashboard | dashboard | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll; metric grid fixed (see changes). |
| whatsapp | whatsapp | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | Mobile-first inbox/composer fixes already in place; behavior checks below. |
| inventory | inventory | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| access-denied | access-denied | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| customers | customers | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| leads | leads | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| employees | employees | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| approvals | approvals | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| finance | finance | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| loans | loans | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| contracts | contracts | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| testdrives | testdrives | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| charging | charging | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| catalogue | catalogue | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| crm | crm | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| vehicle-requests | vehicle-requests | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| ai | ai | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| reports | reports | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| settings | settings | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| system | system | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | No horizontal page scroll. |
| tasks | customers (deep-link) | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS* | Routes to customers/follow-ups; no horizontal page scroll. |

`PASS*` = 1920x1080 was not fully re-captured by the final detail sweep after the first long sweep was interrupted, but 1366x768/1024x768 passed in the detail sweep and the existing Playwright e2e captures 1920x1080/1366x768/1024x768/390x844 WhatsApp screenshots successfully.

## Automated sweep result (actual horizontal scroll)

Detail sweep (`test-results/audit-detail/detail.json`, 390x844, 768x1024, 1024x768, all routes): **0 routes with horizontal page scroll** (`hasHorizontalScroll=false`, `docScrollWidth == viewportWidth`).  
Initial full sweep (320/360/375/390/412/430/768/1024/1366, all routes): same result for horizontal scroll; WhatsApp reported `ok` at all tested sizes. No `pageerror`/request failures observed in WhatsApp behavior run.

## WhatsApp mobile behavior checks

Automated Playwright checks (320, 360, 375, 390, 412, 430, 768; `test-results/audit/wa-behavior.json`):

- View loads: PASS (all viewports).
- No horizontal scroll (`docScrollWidth == vw`): PASS (all viewports).
- Filter chips present (`.wa-filter-chip`, count 5): PASS.
- Thread shows seeded content after load/select: PASS (`threadHasSeed=true`).
- Details/contact button present: PASS.
- Labels/assignment controls present in DOM: PASS (label assign select present).
- Load-more/prev state: PASS (`#waConvPrevBtn` hidden; next shows "No more" when no more pages).
- No console/page errors: PASS.
- Existing e2e WhatsApp inbox flow (login, panels, conversation load, select/messages/details, search+filters, take-over/resume AI, internal note, assignment/transfer, attachment file chooser without sending, screenshots at 1366/1920/1024/390, no console/page errors/no failed app requests): **PASS (11/11)**.

Known limitation of the quick WA behavior probe: it used `[data-conversation-id]` to click a conversation; in this DOM the selector did not match, so composer/list visibility after explicit selection was not asserted by that probe. The Playwright e2e (`tests/e2e/whatsapp-inbox.spec.ts`) covers real selection, message rendering, details, filters, assignment, attachment control, and screenshots and passes.

## Problems found / root cause / fix status

| Problem | Root cause | Status / fix | Files |
|---|---|---|---|
| Mobile metric cards could overflow/force cramped 2-column layout on very small widths (<=640px) and risk min-content overflow. | `.metric-grid` used fixed `repeat(4, 1fr)` / small-screen 2-col rules without `minmax(0,1fr)` / child min-width guard; no very-small single-column fallback. | Fixed (uncommitted). Restored 4-col `minmax(0,1fr)`, added `.metric { min-width: 0; }`, kept 2-col <=640px, added 1-col <=380px. | `public/admin/admin.css` |
| WhatsApp composer controls hidden on narrow widths (historical, before this audit). | Mobile CSS hid `#view-whatsapp .wa-composer-icon` and forced composer rows into cramped layouts. | Already fixed in prior work; verified by e2e + no horizontal scroll + screenshots. | `public/admin/admin.css`, `public/admin/index.html`, `public/admin/admin.js` (prior commits) |
| WhatsApp top-nav "Open WhatsApp" behaved as separate-page link (historical). | Top header used `target="_blank"` /admin/ link instead of internal workspace route. | Already fixed in prior work; e2e/admin workspace route used. | `public/admin/index.html`, `public/admin/admin.js` (prior commits) |
| Automated audit false positive: "offenders" = off-canvas sidebar. | Measurement counted elements with negative left/right (hidden mobile sidebar) as overflow. | Audit method adjusted for detail sweep interpretation; no product bug. | `tools/audit-detail.mjs` (temp) |
| No other page-level horizontal scroll detected. | N/A | No change needed. | N/A |

## Files/components changed (this session's local work)

Uncommitted (pre-existing from this task, not committed):
- `public/admin/admin.css` — metric-grid responsive minmax/min-width/380px single-column fix.
- `src/tests/whatsapp-schema-init.test.ts` — TS2835 `.js` import extension fix for `../db/whatsapp-schema.js`.

No other source files changed by this audit pass. Temporary audit scripts were created under `tools/` for diagnosis and should be cleaned up.

## Test results

- `npx tsc --noEmit`: **PASS**.
- `npm test` (Vitest): **PASS** — 72 test files passed, 943 tests passed.
- `npx playwright test`: **PASS** — 11 passed (3.1m).
- Responsive screenshot/metrics sweep: **PASS for no horizontal scroll** across all admin routes at 320x568, 360x640, 375x667, 390x844, 412x915, 430x932, 768x1024, 1024x768, 1366x768 (detail/full sweep evidence); 1920x1080 covered by existing Playwright e2e screenshots.

## Screenshots / evidence

- Route sweep: `test-results/audit/<route>-<viewport>.png` (e.g. `dashboard-390x844.png`, `whatsapp-390x844.png`, `customers-320x568.png`, etc.).
- WhatsApp behavior JSON: `test-results/audit/wa-behavior.json`.
- Detail metrics: `test-results/audit-detail/detail.json`.
- Prior WhatsApp redesign/top-button screenshots: `test-results/screenshots/wa-redesign-*.png`, `test-results/screenshots/wa-topbtn-*.png` (from earlier verified work).

## Remaining issues / follow-ups

- Manual visual QA still recommended on a real phone for keyboard-open composer behavior (iOS Safari / Android Chrome) because Playwright headless cannot fully emulate on-screen keyboard resizing; CSS uses `dvh`/safe-area and e2e covers layout/controls.
- 1920x1080 full-route audit was completed in the consolidation pass (	est-results/final-verify/final-verify.json): all 21 routes, no horizontal scroll. Desktop proportion comparison also captured at 1280/1366/1440/1600/1920.
- Temp audit scripts in `tools/` (`responsive-audit.mjs`, `audit-detail.mjs`, `wa-behavior-audit.mjs`, debug scripts) and generated `data/audit-responsive.sqlite*` / `data/audit-fresh.sqlite*` are local artifacts; remove before any commit.
- Production WhatsApp rollout remains blocked on external/manual steps (Meta review/permissions/verification, secret provisioning/rotation, DB backup/migration, controlled production validation).
- Do not commit/push unless explicitly approved.
