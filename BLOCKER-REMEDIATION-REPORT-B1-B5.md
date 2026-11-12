# Blocker Remediation Report — B1–B5 (local code only)

Date: 2026-11-12
Scope: local code and tests only. No production DDL, no production data access, no real
Meta calls, no commits/pushes/deploys.

## Result: all authorized blockers fixed; acceptance criteria met.

## B1 — Send actual approved template payloads outside the 24-hour window
Status: FIXED
- Added `whatsappService.sendTemplate(to, name, language, parameters, phoneNumberId)` in
  `src/services/whatsapp.ts`, calling the Meta Graph API with `type: 'template'` and
  optional body parameters. It throws (and the error is persisted as `errorMessage`)
  on any Meta failure; no free-form fallback.
- `sendClaimed` now decides up front: free-form `sendText` only when the window is
  open; otherwise `sendTemplate` using `request.whatsappTemplateName` /
  `whatsappTemplateLanguage` / `whatsappTemplateParameters`. If no approved template
  is available it throws (→ FAILED, non-retryable).
- Added `whatsapp_template_parameters TEXT` column to `vehicle_requests` (DDL +
  additive migration) so parameters can be stored.
- Regression: `distribution-recovery.test.ts` "sends through an approved template
  outside the 24-hour window" now mocks `sendTemplate`, asserts it was called and
  `sendText` was not. Added "never falls back to free-form text outside the
  24-hour window without an approved template".

## B2 — AMBIGUOUS distributions non-resendable
Status: FIXED
- `POST /api/vehicle-requests/:id/send`: an `AMBIGUOUS` row is skipped (reported as
  `AMBIGUOUS`) and never queued or sent.
- `retry-failed` filters only `FAILED` rows, so `AMBIGUOUS` is excluded.
- Cron recovery and `processVehicleRequestDistributions` only handle `QUEUED`/`FAILED`.
- `resolveAmbiguous` remains the only state transition out of `AMBIGUOUS`, conditional
  on `status='AMBIGUOUS'`.
- Regression: `vehicle-request-distribution.test.ts` "does not resend an AMBIGUOUS
  distribution through the send endpoint" (new).

## B3 — Explicit broker WhatsApp opt-in capture, audit history, STOP, re-consent
Status: FIXED
- Added `customer_consent_events` table (DDL + index) in `src/db/customer-ddl.ts`.
- New repository `src/db/customer-consent-events.ts` (`log`, `listForCustomer`).
- `customers.setWhatsAppOptIn` / `setWhatsAppOptOut` in `src/db/customers.ts`, each
  writing a consent event in the same transaction. Re-consent after an opt-out is
  logged as `reconsent`.
- Admin endpoint `POST /api/customers/:id/whatsapp-consent` (`action`: opt_in /
  opt_out / reconsent).
- Inbound webhook: `STOP`/`unsubscribe`/`opt out` sets opt-out; `START`/`subscribe`/
  `opt in` re-consents. Only these keywords change consent; ordinary messages do not.
- Broker approval does not write consent (verified by code and test).
- Regression: `broker-registration.test.ts` "WhatsApp consent (B3)" (2 tests: STOP
  sets opt-out + event; START re-consents).

## B4 — retry-failed uses the durable pipeline
Status: FIXED
- `POST /api/vehicle-requests/:id/retry-failed` no longer calls `sendText` directly.
  It re-runs `checkBrokerDistribution` (consent, phone, window, template) for each
  FAILED row, marks SKIPPED/FAILED accordingly, queues only READY rows, then calls
  `processVehicleRequestDistributions(id)` (claim machinery, backoff, AMBIGUOUS
  exclusion). Request must be OPEN; number must be connected.

## B5 — Broker approval creates/links customer identity
Status: FIXED
- `PATCH /api/whatsapp/broker-applications/:id` approve now resolves a customer
  (reuse existing by phone/whatsapp, else create with `sourceType: 'whatsapp'`) inside
  a transaction, links `customer_id`, then grants `BROKER`. No duplicate customer
  when one already exists.
- Approval does not grant WhatsApp consent.

## Reliability fixes

### R1 — Durable queue processing on Vercel
Status: FIXED
- Removed `setImmediate` from the send endpoint; it now `await`s
  `processVehicleRequestDistributions(id)` before responding, so no work is left
  dangling after the HTTP response. Cron recovery remains the fallback.

### R2 — Cold-start DDL race safety
Status: FIXED
- `BaseDriver.addInit` now catches benign "already exists" errors (PG 42P07/42701/
  42P06/42710/42P16 and SQLite "duplicate column/table/object") and logs them
  instead of rejecting the init chain. Real errors still propagate.
- F1 fix (queue customer schema before CRM) remains in place.

## Acceptance criteria

| Criterion | Status | Evidence |
|---|---|---|
| No free-form outside the 24-hour window | Met | `sendClaimed` uses `sendTemplate` outside window; test asserts `sendText` not called. |
| No broker receives a request without explicit valid opt-in | Met | `checkBrokerDistribution` requires `whatsapp_opt_in` and no opt-out; cron/send tests. |
| STOP prevents all subsequent distributions until explicit re-consent | Met | STOP sets `whatsapp_opt_out_at`; check excludes opted-out; re-consent via START/admin. |
| AMBIGUOUS cannot be resent by any normal retry/send path | Met | Send endpoint skips AMBIGUOUS; retry-failed excludes it; new test. |
| All retry paths enforce identical policies | Met | retry-failed runs `checkBrokerDistribution` + `processVehicleRequestDistributions`. |
| Concurrent workers cannot claim the same distribution | Met | PG test: exactly one of two concurrent claims wins. |
| Application startup does not race or fail on fresh PostgreSQL | Met | Benign-error catch + F1; PG suite 9/9 on fresh DB. |
| SQLite tests, real PostgreSQL tests, typecheck, build pass | Met | See below. |

## Test evidence

- `npm run typecheck`: 0 errors.
- `npm run build`: success.
- `npm test`: **47 files / 748 tests passed** (up from 744; +4 new regression tests).
- `npm run test:postgres`: **9/9 passed** on PostgreSQL 16.15 (fresh empty DB, application
  boot order).

## Not done (owner-gated / out of scope for this authorization)

- B6: apply additive DDL to production (owner-gated).
- B7: Vercel plan decision for the 10-minute cron.
- B8: production env-var configuration.
- B10: live Meta verification.
- B11: stale-doc refresh (partial).

No commits, pushes, deploys, or production writes were performed.
