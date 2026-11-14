# WhatsApp Communication Center

## Scope

Derrick Motors uses the official Meta WhatsApp Business Cloud API. It does not connect to a personal WhatsApp account or use unofficial WhatsApp Web automation.

The implementation includes a shared WhatsApp inbox, multi-number routing, broker applications, owner-controlled broker approval, explicit consent records, vehicle-request distribution, delivery tracking, approved template sending, and a durable distribution queue.

## Current capabilities

- Meta webhook verification (`GET /api/whatsapp/webhook`) and HMAC-SHA256 signature validation (`POST /api/whatsapp/webhook`). Production refuses inbound webhook requests when `WA_APP_SECRET` is missing.
- Inbound/outbound message history and conversation records. Sales and operations employees use a shared team inbox; finance employees do not have WhatsApp access. Conversation assignment remains for accountability, not as a visibility boundary.
- Owner-only phone-number registry with Meta Phone Number ID verification. Both configured business numbers can be used in the shared inbox; inbound routing uses `metadata.phone_number_id`, and each vehicle request selects exactly one sending number.
- Broker registration by the explicit `REGISTER AS NEW BROKER` keyword. Registration creates an application; it does not approve the broker or grant WhatsApp consent.
- Owner-only broker approval/rejection. Approval creates or links a customer identity and grants the BROKER role; it does not opt the person in to WhatsApp messages.
- Explicit WhatsApp opt-in/opt-out state and append-only consent event history. Inbound `STOP` opts out; inbound `START` is the explicit inbound re-consent keyword. Generic `YES` is not a consent keyword.
- Vehicle requests can be distributed to selected, approved, opted-in brokers. Each broker receives an individual private message; brokers do not receive other brokers' contact details or replies.
- Phone numbers are normalized to Meta's digits-only international recipient format. Rwanda local numbers are converted to the `250` country-code form; CRM lookup tolerates common plus/space/dash formatting.
- The sender enforces the 24-hour customer-service window. It sends free-form text only inside the window and uses an approved template outside it. There is no free-form fallback when a template is missing or not approved.
- Distribution queue with atomic claims, leases, bounded retry for definitive HTTP 429 rejection, delivery receipts, and conservative `AMBIGUOUS` handling.
- Owner/admin review and explicit resolution of ambiguous distributions, webhook events and manual replies. Manual text/template sends require an idempotency key; retries cannot resend a sent or uncertain message. A real Meta WAMID status receipt can reconcile an ambiguous manual send.
- Admin inbox, conversation history, internal notes, handling controls, broker applications, distribution status endpoints, registered-number management and Meta template synchronization.

## Required Meta configuration

Set these server-side environment variables in the deployment environment (never in browser code or a committed `.env` file):

- `WA_API_VERSION` (the project default is `v26.0`; confirm the currently supported version in Meta documentation before live activation)
- `WA_PHONE_NUMBER_ID` (default sending number where applicable)
- `WA_ACCESS_TOKEN` (must have `whatsapp_business_messaging` and `whatsapp_business_management`, and access to every configured phone number/WABA)
- `WA_VERIFY_TOKEN`
- `WA_APP_SECRET` (required for production webhook signature verification)
- `WA_API_TIMEOUT_MS` (optional; defaults to 15000 ms and is bounded to 1000–30000 ms)

For multi-number deployments, register both Phone Number IDs and the same WABA ID in Admin → WhatsApp. The owner must select **Verify with Meta** for each number; a number is not considered connected until Meta returns the same Phone Number ID. The shared template registry currently supports one WABA per deployment. A successful webhook verification does not prove outbound permission or message-template approval.

## Consent and messaging rules

- Broker approval, customer status, and WhatsApp consent are separate states.
- A broker must have explicit opt-in and must not have an active opt-out timestamp before a vehicle request can be sent.
- `STOP` blocks future distribution. `START` is the explicit inbound re-consent keyword. Admin consent changes are owner-only and audited.
- The 24-hour service window is measured from the broker's most recent qualifying inbound message.
- Outside that window, only a locally registered template whose status is `APPROVED` may be sent. The owner uses **Sync from Meta** to refresh the local registry from the WABA. Only Meta-approved positional BODY text templates are currently sendable; dynamic header/media/button/carousel templates remain pending until their payload formats are implemented. Manual UI edits cannot mark a template approved.

## Important operational limitations

- Real Meta credentials, webhook delivery, template approval, token scope for all numbers, and actual message delivery still require a controlled live Meta verification.
- Inbound webhook requests are durably recorded in `whatsapp_webhook_events` before acknowledgment. A scheduled recovery worker processes events, uses leases, and parks uncertain outcomes for owner review. Verify this on the deployed Vercel runtime.
- Sales and operations employees have shared inbox access by design. Finance is excluded. Preserve the role checks on every inbox, reply, note and handling route.
- Do not automatically resend `AMBIGUOUS` distributions. Reconcile them using a real Meta receipt or an audited owner decision.
- Never put Meta tokens, app secrets, Supabase service-role keys, admin passwords, or database URLs in the ZIP, frontend assets, logs, or source control.

## Operational references

- Delivery certainty, timeouts, retry state machine, consent lifecycle, 24-hour
  window, AMBIGUOUS reconciliation, cron schedules and concurrent cold start:
  `docs/WHATSAPP-DISTRIBUTION-RELIABILITY.md`.
- Production migration order, Vercel plan/cron check, environment variables,
  safe validation, backup and recovery: `docs/PRODUCTION-PREFLIGHT-B6-B8.md`.
- Disposable PostgreSQL verification (15 checks): `docs/POSTGRES-VERIFICATION.md`.

The sub-daily cron schedules (`*/10` for distribution, `*/1` for webhook events)
require a Vercel plan that allows them; Hobby runs crons at most once per day.
Confirm the plan before launch.
