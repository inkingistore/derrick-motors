# Adversarial Review — B1–B5 Remediation

Date: 2026-11-12
Scope: local code and tests only. No production DDL, data, Meta calls, commits, pushes, or deploys.

## 1. Awaited in-request distribution processing

### Scenario: timeout / termination mid-processing
Evidence (code): `sendClaimed` sets `status='AMBIGUOUS'` and `claimed_by`/`claimed_at`
**before** the network call (`src/services/vehicle-request-distribution.ts`). The
claim lease is 60 s. If the function is killed during `fetch`, the row stays
`AMBIGUOUS` (never auto-resent) and requires explicit admin resolution or a Meta
receipt. If killed before the AMBIGUOUS update (during claim), the row is
`PROCESSING` with an expiring lease and is recovered by the cron's
`recoverStale()`. No row is silently lost; unsent rows remain `QUEUED`/`PROCESSING`
and are recoverable by `/api/cron/whatsapp-distribution`.

### Scenario: partial success across multiple brokers
Evidence: the send endpoint loops per broker, and `processVehicleRequestDistributions`
loops per distribution, marking each independently (`markSent`/`markFailed`/
`markSkipped`). A failure on broker N does not abort brokers N+1. Verified by
`vehicle-request-distribution.test.ts` (multi-broker path) and the per-row status
refresh added to the response.

### Scenario: already-sent messages cannot be duplicated by retry
Evidence: the send endpoint skips rows whose status is `SENT`/`DELIVERED`/`READ`
and reports their status without re-queueing. `retry-failed` filters only
`FAILED` rows. `processVehicleRequestDistributions` filters `QUEUED`/`FAILED`.
Regression test: "does not resend an AMBIGUOUS distribution through the send
endpoint" (status stays `AMBIGUOUS`, no `sendText`/`sendTemplate` call).

### Scenario: unsent distributions remain recoverable
Evidence: rows left `QUEUED` (or `PROCESSING` with an expired lease) are picked up
by `runDistributionRecovery` (cron, every 10 min) and by a re-run of the send
endpoint. Recovery re-applies consent/window/template checks before sending.
Verified by `distribution-recovery.test.ts` (expired-lease recovery test).

### Scenario: Meta API timeout / connection failure
Evidence: `sendText`/`sendTemplate` use `fetch` with no client-side timeout, so a
hung request can exceed Vercel's `maxDuration` (60 s) and be killed → row stays
`AMBIGUOUS` (conservative; admin resolves). A fast failure (HTTP 4xx/5xx or
network error) throws with Meta's message, which is persisted via `markFailed`.
Retryable errors (`timeout`, `429`, `5xx`, `network`, `fetch`) re-queue with
exponential backoff capped at 30 s, max 3 retries; non-retryable failures go to
`FAILED`. Verified by `distribution-recovery.test.ts` (transient 429 backoff test).

### Scenario: ambiguous outcomes
Evidence: `AMBIGUOUS` is never moved by recovery or the cron; `resolveAmbiguous`
is conditional on `status='AMBIGUOUS'` (PG test verifies a second decision returns
null and does not overwrite). `markDelivered`/`markRead` settle `AMBIGUOUS` only
from a real receipt.

### Scenario: misleading success
Evidence (fix): the send endpoint now re-fetches distributions after processing and
patches each result's status, so the 201 response reports the actual post-processing
state (`SENT`/`FAILED`/`SKIPPED`/`AMBIGUOUS`) rather than the pre-processing
`QUEUED`. `queued` count is recomputed from the refreshed statuses.

## 2. BaseDriver.addInit cold-start race handling

### Exact errors caught
`isBenignSchemaError` (`src/db/base.ts`) returns true only for:
- PG codes `42P07` (duplicate table), `42701` (duplicate column), `42P06`
  (duplicate schema), `42710` (duplicate object), `42P16`.
- Messages containing `already exists`, `duplicate column`, `duplicate table`,
  or `duplicate object`.

### What still fails loudly
Permission denied (`42501`), syntax errors (`42601`), connection failures
(`08006`), FK violations (`23503`), and any unrecognized error are NOT benign and
rethrow, rejecting the init chain. A rejected chain makes every query fail and the
endpoint return 500. Verified by `src/tests/schema-race.test.ts` (9 tests).

### Concurrent initialization test
Two concurrent `addInit` registrations on the same driver are serialized by the
`this.init = this.init.then(...)` chain; the second awaits the first. Under
multi-instance Vercel cold starts, concurrent DDL is tolerated via the benign
catch (e.g. `duplicate column name: whatsapp_template_parameters` was observed
and ignored during this review's test run without breaking the suite). F1 fix
ensures a fresh database boots in the application's real order (PG suite 9/9).

## 3. Consent flow

### STOP immediately blocks future distributions
Evidence: `customers.setWhatsAppOptOut` sets `whatsapp_opt_out_at` in a transaction;
`checkBrokerDistribution` returns `SKIPPED` when `whatsapp_opt_out_at` is set.
Recovery re-runs `checkBrokerDistribution` before sending. Regression test:
`broker-registration.test.ts` "opts a customer out on inbound STOP" verifies
`whatsapp_opt_in=0` and `whatsapp_opt_out_at` set, plus a consent event row.

### START restores consent only through explicit policy
Evidence: inbound `START`/`subscribe`/`opt in` calls `setWhatsAppOptIn`, which logs
`reconsent` if a prior opt-out event exists, otherwise `opt_in`. Ordinary messages
do not change consent. Admin endpoint requires `session.isAdmin`. Regression test:
"re-consents explicitly on inbound START".

### Consent history and timestamps preserved
Evidence: `customer_consent_events` stores `action`, `source`, `actor`, `note`,
`created_at` per event; `setWhatsAppOptIn/Out` write in the same transaction as
the state change. Tests assert events exist with correct actions.

### Admin consent authorized and audited
Evidence: `POST /api/customers/:id/whatsapp-consent` requires `requireAdmin` and
`session.isAdmin`; logs actor as `'owner'` with source/note. Non-owner employees
receive 403.

## Test evidence (post-adversarial changes)

- `npm run typecheck`: 0 errors.
- `npm run build`: success.
- `npm test`: **48 files / 751 tests passed**.
- `npm run test:postgres`: **9/9 passed** on PostgreSQL 16.15 (fresh empty DB).

## Remaining blockers

1. B6: apply additive DDL to production (owner-gated).
2. B7: Vercel plan decision for the 10-minute distribution cron.
3. B8: production env-var configuration.
4. B10: live Meta verification.
5. B11: stale-doc refresh (partial).
6. `sendText`/`sendTemplate` have no client-side timeout (`AbortController`); a
   hung Meta request can exceed Vercel's 60 s `maxDuration` and leave an
   `AMBIGUOUS` row (conservative but requires admin resolution). Recommended
   follow-up, not a blocker for DDL migration.
7. Consent endpoint is owner-only; if employee-level consent capture is desired,
   the permission model needs revisiting.

No commits, pushes, deploys, or production writes were performed.
