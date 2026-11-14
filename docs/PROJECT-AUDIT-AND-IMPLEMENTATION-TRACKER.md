# Derrick Motors — Project Audit & Completion Tracker

Updated: 2026-11-12
Working source: `derrick-motors-build` extracted from the user-supplied project archive.

## Product scope

The completion target is the whole Derrick Motors application, not only WhatsApp:

- Public EV website, inventory, vehicle detail pages, SEO and customer lead capture.
- Admin workspace, employee access, customer 360, leads, follow-ups and tasks.
- Internal dealer/model/physical-vehicle/offer CRM and vehicle discovery/import.
- Broker applications, vehicle requests and private broker distribution.
- Official WhatsApp inbox, multi-number routing, consent, approved templates and delivery reconciliation.
- Loans, commission ledger, showroom partner shares and referral rewards.
- EV charging station directory and data synchronization.
- Supabase/PostgreSQL, storage, Vercel cron and production configuration.

## Existing architecture observed

- Node.js 22 + Express + TypeScript.
- Vanilla HTML/CSS/JavaScript public site and admin UI.
- SQLite for local development; PostgreSQL for explicitly selected or deployed production environments.
- Supabase Storage for durable production uploads.
- Vercel serverless entry at `api/index.js` with cron routes in `src/routes/cron.ts`.
- Meta WhatsApp Cloud API integration in `src/services/whatsapp.ts` and `src/routes/whatsapp.ts`.
- 24 API route modules, 17 service files, 53 DB files and 63 test/fixture files in `src/tests`.

## Changes made in this working pass

### Distribution safety

- `vehicle_request_distributions.claim()` now claims only `QUEUED` rows. A `FAILED` row must be explicitly transitioned to `QUEUED` by the owner retry flow.
- Normal in-request queue processing now selects only `QUEUED` rows.
- Send endpoint queue transitions are conditional and cannot overwrite `SENT`, `DELIVERED`, `READ`, `PROCESSING` or `AMBIGUOUS` states. The selected sending number is persisted when a pending/failed/skipped row is explicitly queued.
- Retry-failed transition is conditional on the row still being `FAILED`.
- `markSent()` now requires the active worker identity and only transitions that worker's `AMBIGUOUS` row to `SENT`.
- Admin AMBIGUOUS resolution is blocked while a live worker lease remains; expired leases can be reconciled.
- `markFailed()` and `markSkipped()` no longer overwrite confirmed `SENT`, `DELIVERED` or `READ` states.

### Schema-race safety

- Removed PostgreSQL `23505` (unique violation) and `42P16` (invalid table definition) from benign schema-race errors. These must fail loudly rather than being mistaken for duplicate DDL.
- Added regression assertions for both codes.
- Updated the customer-schema comment to reflect its actual boot dependency through `crm-schema.ts`.

### Finance integrity

- Receipt posting locks the commission case row on PostgreSQL (`SELECT ... FOR UPDATE`) before recalculating outstanding commission, preventing concurrent receipts from exceeding the approved expected amount.
- Owner approval of commission/referrer terms takes the same case lock and checks receipt history inside the transaction, preventing a race between the first receipt and term changes.
- New tests cover concurrent receipt posting and the standard 20% showroom partner share followed by a 10% referrer reward on Derrick Motors' net commission.
- New commission cases linked to a dealer start with the standard 20% partner-share rate; the owner must still explicitly approve case terms.

### Shared WhatsApp inbox and outbound safety

- Sales and operations employees now share the same inbox, conversation history, notes and replies; conversation assignment remains available for accountability. Finance remains excluded from WhatsApp access.
- Added durable idempotency records for manual text/template replies. Repeated browser/API requests with the same `Idempotency-Key` cannot send twice.
- Manual send outcomes that cannot be confirmed are parked as `AMBIGUOUS`; stale `PROCESSING` rows are recovered by the webhook cron, owner review is audited, and no review action automatically resends.
- A later Meta status receipt reconciles an ambiguous manual send by WAMID and restores the outbound inbox message if the initial history write failed.
- The browser stores pending idempotency keys in session storage and keeps them after network/ambiguous outcomes. API header merging was corrected so the idempotency header does not remove JSON `Content-Type`.
- Consent `STOP`/`START` interception occurs before outbound-number eligibility checks. Consent is still persisted when a number is not yet verified, but no outbound reply is attempted from an unverified/disconnected number.

### Meta phone-number and template onboarding

- Added owner-only UI to register both Meta Phone Number IDs, WABA ID and assigned employee.
- Added owner-only live Meta Phone Number ID verification. A number cannot be marked connected by a manual PATCH; it must pass the Meta verification request.
- Vehicle requests, manual replies and broker distributions require both `connection_status=connected` and `verification_status=verified`.
- Added owner-only template catalogue sync from the registered WABA. The local registry is reset to non-sendable before applying a successful Meta snapshot; missing/paused/disabled/pending templates fail closed.
- Only Meta-approved positional BODY text templates are currently marked sendable. Dynamic header/media/button/carousel payloads remain pending until their sending payload implementation exists. Manual API edits cannot mark a template approved.
- The current shared template registry intentionally supports one WABA per deployment; both configured business numbers should belong to that WABA.

### Reporting and runtime readiness

- Added aggregate `/api/reports` data and a Reports view available to the viewer role without exposing customer PII. Sales/operations/finance access follows the employee permission matrix.
- Added a real database read to `/api/health`; database/schema failures return 503 degraded. Missing optional persistent storage is reported separately.
- `dbReady` no longer swallows local JSON migration errors; requests fail closed with 503 rather than entering partially initialized state.
- Added a Tasks navigation alias to the existing customer workspace so `#/tasks` resolves to the actual task UI.
- Corrected the package identity/description to reflect Derrick Motors as an EV brokerage platform, pinned the supported Node major to 22, and removed stale generated `dist/` from the working source.

### Employee workspace access

- Sales and operations employees can access the shared WhatsApp inbox, consistent with the shared-communication policy and backend role permissions.
- Finance employees can access the finance workspace.
- Employee customer screens hide customer-write controls from roles that only have read permission.
- Added a real `#/tasks` router alias to the customer workspace so the Tasks & Reminders navigation opens the existing task tools.
- WhatsApp template management and webhook review panels remain owner-only, while sales/operations can view conversations and send permitted replies.
- Viewer accounts now land in a new aggregate-only `/api/reports` workspace. The endpoint returns no customer/lead names, phone numbers, bank details or referral notes; roles without `reports.read` are denied.

### Durable inbound WhatsApp webhook

- Added `whatsapp_webhook_events` with unique payload digest, atomic claim, worker lease, completed and AMBIGUOUS states.
- Webhook payloads are signature-checked and durably stored before the Meta callback receives `200 OK`.
- Inbound WAMIDs are atomically reserved before AI/outbound side effects; duplicate deliveries cannot trigger a second AI response. AI conversation history and inbox threads are scoped by the selected WhatsApp number.
- Status updates are processed from the same `messages` webhook field.
- A one-minute Vercel cron recovers queued events. Expired processing leases become AMBIGUOUS rather than being replayed.
- Owner-only API/UI lists AMBIGUOUS webhook events and manual reply outcomes, and permits an audited close/review action; it never resends automatically.
- Manual text/template replies now require an idempotency key. A repeated key returns the prior result; uncertain Meta outcomes are parked as AMBIGUOUS, definite rejections can be retried safely, stale PROCESSING rows are recovered to AMBIGUOUS by the webhook cron, and a later real Meta receipt reconciles the manual-send row and inbox history.
- Completed/reviewed webhook payload bodies are cleared; the event digest and metadata remain for deduplication/audit. Manual-send payloads are retained for idempotency and owner review.
- Added owner-only Meta template sync via `GET /{WABA_ID}/message_templates`; manual UI edits cannot mark a template APPROVED. The shared template registry currently supports one WABA per deployment.
- Added an owner-only number registry UI and phone-number verification flow against Meta's Phone Number ID endpoint. A number cannot be manually marked connected; distribution and manual sends require both `connection_status=connected` and `verification_status=verified`.

### Health check

- `/api/health` now performs a real database read and returns `503 degraded` if the DB connection/schema is not ready. Missing production storage remains reported as a storage diagnostic without incorrectly marking the whole site unhealthy.
- `dbReady` no longer swallows local JSON migration errors; the app startup middleware fails closed with HTTP 503 instead of allowing requests into a partially initialized database.

### Documentation and archive hygiene

- Rewrote README with the current architecture, environment variables, WhatsApp Meta setup, `messages` webhook subscription, consent/window rules, cron requirements and production gates.
- Added `scripts/verify-local.ps1` to run `npm ci`, typecheck, full Vitest, optional loopback PostgreSQL verification and production build in one local gate.
- Split TypeScript build configuration: `npm run typecheck` still checks test sources, while `npm run build` uses `tsconfig.build.json` and excludes tests from production `dist/` output.
- Removed stale temporary scripts (`tmp-*.ts/js`, `fix-tests.js`), unused legacy deployment files (`server.js`, `Procfile`, `render.yaml`) and the ignored, stale generated `supabase-seed.sql` snapshot from the delivery working copy. The canonical seed generator remains `scripts/seed-supabase.ts`.

## Important remaining audit items

1. **Inbound WhatsApp queue verification:** implementation is present but must be run through the full Vitest suite and real PostgreSQL tests; then validate webhook retries and event processing using Meta's test number.
2. **Meta template sync:** owner-only sync now reads the configured WABA's template catalogue, maps only Meta `APPROVED` positional templates to sendable, and fails closed for pending/rejected/paused/disabled/named-parameter templates. Still needs a live test with a token carrying `whatsapp_business_management`.
3. **Multi-number token access:** one `WA_ACCESS_TOKEN` is shared. Confirm the token can access every configured phone number/WABA.
4. **Production migration:** apply only after a backup/PITR checkpoint and owner approval; do not run automatically on production.
5. **Vercel cron plan and secret:** verify the deployed plan supports the configured 10-minute schedule and that `CRON_SECRET` is present.
6. **Live Meta test:** verify webhook handshake, signature, inbound event, template send, status receipt and multi-number routing with a dedicated test number before production traffic.
7. **Employee role review:** test sales/operations shared inbox access, finance restrictions and owner-only approvals in the browser and API.
8. **Dependency verification:** install dependencies from the lockfile and run the complete test/typecheck/build suites in a network-enabled Node environment.
9. **Documentation:** README has been refreshed; historical release reports still contain old states and should remain clearly labeled as historical evidence.
10. **Production secrets:** never place `.env`, tokens, database backups or session files in the delivery archive. Rotate any real credentials that were ever included in an uploaded archive.

## Verification in this environment

- TypeScript parser pass: 193 `.ts` files, zero syntax diagnostics (global TypeScript transpile check).
- Admin JavaScript syntax check: passed with `node --check`.
- `vercel.json` parses as valid JSON.
- WhatsApp DDL executes successfully in an isolated SQLite smoke test, including the new `whatsapp_webhook_events` and `whatsapp_manual_sends` tables.
- The webhook/manual-send DDL and SQL smoke test passes on SQLite for payload deduplication, single claim, lease recovery, idempotent manual sends and no-duplicate replay.
- Full Vitest, `npm run typecheck` and `npm run build`: **not run successfully**. The archive did not contain a usable dependency installation; `npm ci` could not complete in this environment. The attempted typecheck reported missing packages/types, and Vitest was unavailable. No claim of test success is made for this working pass.
- No production Supabase access, Meta API calls, real WhatsApp messages, commit, push or deploy were performed.

## Release rule

The final project is not complete until the durable inbound WhatsApp queue, remaining audit fixes, documentation, full local tests, real PostgreSQL verification and a controlled Meta test are complete. Production migration and deployment remain separate owner-approved actions.
