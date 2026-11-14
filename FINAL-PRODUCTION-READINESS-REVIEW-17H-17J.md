# Final Production-Readiness Review — 17H–17J WhatsApp Broker Distribution

Date: 2026-11-14 (current verification pass)
Scope: broker registration, vehicle requests, and the WhatsApp distribution queue
(17H–17J), plus the Step 1–3 changes and the B1–B5 remediation.
Baseline: `HEAD == origin/main == 3c9feb8` ("Add durable WhatsApp broker
distribution"). The Step 1–3 work, remediation, new tests, and documentation
updates remain **uncommitted** in the working tree.

No production data was accessed or modified. No migration was applied, no real
Meta call was made, and no commit, push, or deploy was performed in this pass.

## 1. Decision

**Code and local infrastructure: READY for owner-gated production activation.**

**Production: NOT ACTIVATED.** Production still runs the pre-17H schema until
the owner completes B6 (additive DDL + verified backup), B7 (Vercel plan/cron),
B8 (environment variables), and B10 (live Meta verification), then authorizes
the commit/push/deploy. Until then, live broker distribution must stay disabled.

The three critical defects and the high-severity gaps from the 2026-11-12 review
are closed and covered by tests. The remaining work is configuration and
owner authorization, not unresolved code defects.

## 2. Verified in this pass

| Check | Result |
|---|---|
| `npm test` | **55 files / 803 tests passed** |
| `npm run test:postgres` | **15/15 passed** on PostgreSQL 16.15, fresh disposable database |
| `npm run typecheck` | clean |
| `npm run build` | clean |
| New Meta certainty tests | **10/10** (`src/tests/whatsapp-delivery-certainty.test.ts`) |
| Concurrent cold-start test | passed (two `PgDriver` instances, one table, both init chains succeed) |

### Delivery certainty and timeouts

- Every outbound call uses `AbortController`; `WA_API_TIMEOUT_MS` defaults to
  15,000 ms and is bounded to 1,000–30,000 ms.
- Definite failures (typed HTTP 4xx, including 429) are distinguished from
  uncertain outcomes (timeout, connection failure, 5xx, unreadable response,
  missing WAMID).
- Tests cover success, approved-template payload, 400, 429, 5xx, connection
  failure, `AbortController` timeout, missing WAMID, and unreadable 200/400
  responses.

### Distribution queue and retry

- Claiming is a single conditional `UPDATE` with a 60-second lease; two workers
  cannot send the same row.
- The row is written to `AMBIGUOUS` **before** the Meta call. A killed process
  therefore cannot be mistaken for "not sent".
- `AMBIGUOUS` is never requeued or resent by the send endpoint, `retry-failed`,
  cron recovery, or stale-lease recovery. Only a real Meta receipt or an audited
  owner/admin resolution settles it.
- HTTP 429 requeues with bounded backoff (2 s, 4 s, 8 s, capped at 30 s; max 3
  retries). Other 4xx rows go to `FAILED` and only the explicit `retry-failed`
  action may requeue them, after re-running consent/window/template checks.
- Processing is awaited inside the send request; cron recovery is the fallback.

### Consent and 24-hour window

- Consent lives on `customers.whatsapp_opt_in*`, with append-only history in
  `customer_consent_events`.
- Inbound `STOP` (and equivalents) opts out; `START` is the explicit
  re-consent. A generic `YES` is not consent.
- Broker approval creates or links the customer identity and grants `BROKER`;
  it never grants consent.
- Distribution requires opt-in and no opt-out, and the check is re-run
  immediately before every send.
- Inside the 24-hour window: free-form text. Outside it: only an approved
  template; there is no free-form fallback.
- The window lookup now compares the digits-only form of the stored phone, so
  `+250...` and `250...` rows both match. This fixed the 8 failures found in the
  full run.

### Schema initialization

- Init tasks are serialized with a transaction-scoped PostgreSQL advisory lock
  (`pg_advisory_xact_lock`), which also works through a transaction-mode pooler.
- `isBenignSchemaError` tolerates only `42P07`, `42701`, `42P06`, `42710` and
  known SQLite duplicate-object messages. `23505` and `42P16` deliberately fail
  loudly so genuine unique violations and invalid definitions are not hidden.
- The application boot order is preserved (customer schema before CRM/foreign
  keys), and the fresh-database test verifies it.

### Other guards

- Production uploads are refused when Supabase Storage is unconfigured; there is
  no `/tmp` fallback. Health reports `storage` and `storagePersistent`.
- The charging cron is a live getter; when `CHARGING_ENABLED` is unset it returns
  `{ ok: true, skipped: true }` and makes no paid calls.

## 3. Defects closed since the 2026-11-12 review

| ID | Defect | Status |
|---|---|---|
| B1 | Approved templates were never sent outside the 24-hour window | Fixed: `sendTemplate` used; no free-form fallback |
| B2 | `AMBIGUOUS` could be queued or resent | Fixed: excluded from every normal path |
| B3 | Consent was not captured or audited | Fixed: opt-in/out, STOP/START, history, owner endpoint |
| B4 | `retry-failed` bypassed the durable pipeline | Fixed: re-runs policy and claim pipeline |
| B5 | Approval did not create/link a customer identity | Fixed: transactional link/create + `BROKER` grant |
| R1 | `setImmediate` left work dangling after the response | Fixed: processing is awaited |
| R2/B9 | Concurrent cold-start DDL race | Fixed: advisory lock + strict benign-error policy |
| — | Meta calls had no bounded timeout | Fixed: `AbortController` + certainty classes |
| — | Phone formatting broke the 24-hour lookup | Fixed: compacted-phone SQL expression |

## 4. Owner-gated actions still required

1. **B6 — production DDL.** The production backup has been taken and fully
   restore-verified (2026-11-15). Review the additive objects and order, then
   run the explicit migration (or deploy the new process). See
   `docs/PRODUCTION-PREFLIGHT-B6-B8.md`.
2. **B7 — Vercel plan and cron.** The `*/10` distribution and `*/1` webhook
   schedules require Pro or an external scheduler; Hobby runs daily only.
3. **B8 — environment variables.** Set `DB_ENGINE=postgres`, `DATABASE_URL`,
   `ADMIN_PASSWORD`, `SESSION_SECRET`, the `WA_*` values, `CRON_SECRET`, and
   storage values if used; validate without sending real messages.
4. **B10 — live Meta verification.** Webhook verify token, signature secret,
   subscriptions, a controlled internal-number test, and template sync.
5. **Commit/push/deploy.** The Step 1–3 and remediation changes are committed at
   `81caf3d` and pushed. The restore-verification tooling is not yet committed.
6. **Production schema type check.** Confirmed: production `customers.id` is
   `integer` with `nextval('customers_id_seq')`, matching the additive foreign
   keys.

## 5. Not verified / limitations

- No live Meta API call, real webhook delivery, or Vercel runtime execution.
- Production backup/restore drill completed on 2026-11-15: 7 schemas, 41
  tables, 573 columns, 146 indexes, 107 constraints, 39 sequences, and 94 rows
  matched after excluding the Supabase-platform `vault` extension.
- No multi-WABA/multi-token production test.
- The local PostgreSQL gate uses a disposable loopback database, not Supabase.

## 6. Non-blocking hygiene

- Legacy `server.js`, `Procfile`, `render.yaml`, `smoke-test.js`, `fix-tests.js`,
  `tmp-mic-import.ts`, `tmp-vr.ts`; `tmp-t1.mjs` is tracked and
  `tmp-pg-race-probe.mjs` is untracked. Do not run `tmp-t1.mjs`; it targets an
  old fetch shape.
- Dead `src/lib/session-store.ts` and unused `express-session` /
  `connect-pg-simple`.
- Tracked `data/db.sqlite` and `data/*.json`; outdated README; `npm audit fix`
  for `qs`.
- `BLOCKER-REMEDIATION-REPORT-B1-B5.md` and `ADVERSARIAL-REVIEW-B1-B5.md` are
  historical snapshots. The current timeout and advisory-lock policy is the one
  described in this report and in `docs/WHATSAPP-DISTRIBUTION-RELIABILITY.md`.

## 7. Recommendation

Proceed to owner review of B6/B7/B8. Do not enable live broker distribution
until those checks, a verified backup, and a controlled Meta test are complete.
