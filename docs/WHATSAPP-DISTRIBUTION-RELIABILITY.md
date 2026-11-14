# WhatsApp broker distribution: delivery certainty and retries

## Meta API timeout

Outbound text and approved-template sends use `AbortController`. `WA_API_TIMEOUT_MS` defaults to 15,000 ms and is bounded by the service to 1,000–30,000 ms. The timeout covers the HTTP request and response-body read.

A client-side timeout or network failure does **not** prove Meta rejected the message. Meta may have accepted the request before the connection was lost. The service raises `WhatsAppDeliveryOutcomeUnknownError` for:

- request timeout or network/connection failure;
- Meta HTTP 5xx responses;
- unreadable success/5xx responses;
- responses without a WhatsApp message ID.

## Distribution state machine

Before calling Meta, a claimed distribution is changed from `PROCESSING` to `AMBIGUOUS`. This is a conservative write-ahead state. The outcome is handled as follows:

| Outcome | Distribution state | Automatic resend |
|---|---|---|
| Meta returns a message ID and local persistence succeeds | `SENT` | No |
| Meta explicitly rejects with HTTP 429 | `QUEUED` with bounded backoff, at most 3 retries | Yes, because the response is a definitive rejection |
| Meta explicitly rejects with another 4xx | `FAILED` | Only explicit admin retry after policy checks |
| Timeout, network failure, HTTP 5xx, unreadable response, missing message ID | `AMBIGUOUS` | Never |
| Meta returns a message ID but local `SENT` persistence fails | `AMBIGUOUS` with diagnostic | Never |

An `AMBIGUOUS` row is excluded from normal send and retry paths. It can be settled by a real Meta delivery receipt or an audited owner/admin decision. A manual decision must be based on an external check; it must not be used merely to clear the queue.

## Delivery receipt ordering

Webhook delivery statuses are monotonic: `SENT` → `DELIVERED` → `READ`. A late lower-ranked status must not downgrade a more advanced status. A late `FAILED` event must not overwrite an already delivered/read message.

## Operational checks

1. Inspect the distribution row and its `error_message`.
2. Search Meta webhook/status events for the message ID when one is available.
3. If a receipt arrives, reconcile the row to the corresponding delivered/read state.
4. If no receipt is available, an owner must verify the outcome in Meta before choosing an audited resolution. When uncertain, leave the row `AMBIGUOUS`.
5. Never bulk-reset `AMBIGUOUS` rows to `QUEUED`.

## Important limitation

This design prioritizes avoiding duplicate broker notifications over automatic recovery when delivery is uncertain. Some rows may require manual review. That is intentional until Meta provides a definitive receipt or the operator verifies the outcome.

## Manual inbox replies

Manual text and template replies use a caller-supplied `Idempotency-Key`, generated and retained by the admin UI in session storage. The server persists a `whatsapp_manual_sends` row before calling Meta. Repeating the same key with the same payload returns the prior result; it does not call Meta again.

- Confirmed Meta acceptance is persisted as `SENT` with its WAMID before the inbox history write.
- Definite Meta 4xx rejection is persisted as `FAILED`; the same key may be retried because Meta explicitly rejected the request.
- Timeout, connection failure, HTTP 5xx, missing WAMID, or failure to persist a confirmed Meta acceptance is `AMBIGUOUS` and cannot be automatically resent.
- A real Meta status receipt can reconcile an ambiguous manual send by WAMID and restore the outbound inbox history.
- Stale `PROCESSING` manual sends are moved to `AMBIGUOUS` by the scheduled webhook recovery worker. Owner review is audited and never resends the message.

## Meta template and number eligibility

A registered number is eligible for outbound traffic only when both `connection_status=connected` and `verification_status=verified`. The owner verifies the Phone Number ID with Meta; manual PATCH cannot bypass this check. The owner also synchronizes templates from the configured WABA. Only Meta-approved positional BODY text templates are sendable; payload types not yet implemented remain pending.

## Consent lifecycle and re-consent

Consent lives on the customer, not on the broker application or the vehicle
request:

- `customers.whatsapp_opt_in` (0/1) is the current decision.
- `customers.whatsapp_opt_in_at`, `whatsapp_opt_in_source` and
  `whatsapp_opt_out_at` record when and why it changed.
- `customer_consent_events` is the append-only history (`action`, `source`,
  `actor`, `note`, `created_at`). History rows are never rewritten.

Rules:

1. Broker registration never grants consent. Approval creates or links the
   customer identity and grants the `BROKER` role; it does not opt the person in.
2. Distribution requires `whatsapp_opt_in = 1` and `whatsapp_opt_out_at IS NULL`.
3. Inbound `STOP` (also `unsubscribe`, `opt out`, `cancel subscription`) records
   the opt-out timestamp and a consent event. Consent keywords take precedence
   over broker-registration prompts.
4. Inbound `START` is the explicit re-consent keyword. A generic `YES` is not
   consent. Re-consent after an opt-out must be that explicit inbound action or
   an audited owner action.
5. The owner-only `POST /api/customers/:id/whatsapp-consent` endpoint records an
   admin grant/revoke with an actor and note.
6. An opted-out broker is excluded before queueing and re-checked immediately
   before every send, so an opt-out that arrives while a row is queued or
   retrying is respected.

## 24-hour window and approved templates

The window is measured from the broker's most recent qualifying inbound message
to the same business number. It is evaluated from `whatsapp_messages` for the
selected `phone_number_id` and the broker's normalized phone variants.

- Inside the window: free-form text is allowed.
- Outside the window: only a locally registered template whose status is
  `APPROVED` is sent. The template name, language and parameters are stored on
  the vehicle request (`whatsapp_template_name`, `whatsapp_template_language`,
  `whatsapp_template_parameters`).
- There is no free-form fallback. If no approved template exists, the
  distribution is `SKIPPED` (or `FAILED` for a claimed row) with a reason.
- The owner refreshes the local registry with **Sync from Meta**. A manual UI
  edit cannot mark a template approved.

## Durable queue and retry

Distribution rows move through
`PENDING → QUEUED → PROCESSING → AMBIGUOUS → SENT → DELIVERED → READ`, with
terminal `FAILED`/`SKIPPED`. A worker claims a row with one conditional
`UPDATE` and a 60-second lease, so the send request and the cron (or two cron
invocations) cannot send the same row twice.

Before the network call the row is written to `AMBIGUOUS`. This write-ahead
state is the guarantee: a process killed at any point after it cannot be
mistaken for "not sent". Only a definitive Meta response settles it:

- Message ID returned and `SENT` persisted → `SENT`; never resent.
- HTTP 429 → `QUEUED` with `retry_count + 1` and exponential backoff (2 s, 4 s,
  8 s, capped at 30 s), at most 3 retries.
- Other 4xx → `FAILED`; only the explicit `retry-failed` action may requeue it,
  and that action re-runs consent/window/template policy first.
- Timeout, connection failure, 5xx, unreadable response, missing message ID, or
  a local persistence failure after Meta accepted → stays `AMBIGUOUS`; never
  resent automatically.

`recoverStale()` requeues a `PROCESSING` row whose lease expired. A row parked
in `AMBIGUOUS` is never touched by that recovery. `processVehicleRequestDistributions`
runs inside the send request (it is awaited before the response), and
`runDistributionRecovery` is the cron fallback; both call the same
`sendClaimed` policy.

## AMBIGUOUS reconciliation

`AMBIGUOUS` means the message may or may not have reached the broker. Resolve it
only with evidence:

1. A real Meta status receipt (`sent`, `delivered`, `read`, `failed`) reconciles
   the row by WAMID.
2. Otherwise an owner/admin verifies the outcome in Meta and calls
   `POST /api/vehicle-requests/ambiguous/:id/resolve` with `sent` or `failed`.
   The update is conditional on the row still being `AMBIGUOUS`, and it records
   the WAMID or note. It never sends anything.
3. Never bulk-reset `AMBIGUOUS` rows to `QUEUED`. When uncertain, leave them.

## Cron configuration

`vercel.json` schedules:

| Path | Schedule | Purpose |
|---|---|---|
| `/api/cron/whatsapp-distribution` | `*/10 * * * *` | Recover expired leases and send due `QUEUED` rows |
| `/api/cron/whatsapp-webhook-events` | `*/1 * * * *` | Process durably queued inbound webhook events |
| `/api/cron/charging` | `0 1 * * *` | Daily catalog sync (skips when `CHARGING_ENABLED` is unset) |
| `/api/cron/discovery` | `0 2 * * *` | Daily discovery run |

Set `CRON_SECRET`; Vercel sends it as `Authorization: Bearer <secret>` and the
route rejects a mismatch. In development without a secret the routes stay
callable. The sub-daily schedules require a Vercel plan that allows them; on
Hobby, crons run at most once per day, so distribution and webhook recovery
would not run often enough. Confirm the plan before launch (see
`docs/PRODUCTION-PREFLIGHT-B6-B8.md`).

## Concurrent cold start

Schema initialization is serialized across application instances with a
transaction-scoped PostgreSQL advisory lock (`pg_advisory_xact_lock`). Two
instances booting at once both run `CREATE TABLE IF NOT EXISTS`; without the
lock PostgreSQL can raise `23505` on `pg_class_relname_nsp_index`. The lock
makes the second instance wait, after which every statement is a true no-op.
The lock is transaction-scoped so it remains correct through a transaction-mode
pooler. `23505` is deliberately not treated as a benign schema error, because it
also covers genuine application unique violations.
`docs/POSTGRES-VERIFICATION.md` records the concurrent-initialization test.

## Production migration and recovery

The 17H–17J schema is purely additive: new tables plus new columns on
`customers` and `vehicle_requests`. Nothing existing is dropped, rewritten or
back-filled. Apply it in the order the application boots, take a verified
backup first, and follow `docs/PRODUCTION-PREFLIGHT-B6-B8.md` for the exact
objects, environment variables, cron plan check, backup and recovery steps.
