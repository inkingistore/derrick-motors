# Derrick Motors

Derrick Motors is an EV-focused vehicle brokerage and customer-management platform for Rwanda. It combines a public vehicle website with an internal CRM, vehicle/dealer inventory, customer follow-ups, finance tracking, an AI assistant and an official Meta WhatsApp Business integration.

## Product modules

- **Public website:** EV inventory, vehicle detail pages, financing information, charging-station information, SEO and customer lead capture.
- **Admin workspace:** dashboard, inventory, leads, Customer 360, employee accounts, tasks, approvals, reports and system settings.
- **Internal CRM:** dealers/showrooms, vehicle models, physical vehicles, offers, offer photos, duplicate review and activity history.
- **Customer operations:** customer identity, lead links, employee assignment, follow-up tasks, bank-loan tracking and source/referrer approvals.
- **Finance desk:** commission cases, receipts, showroom partner payouts and owner-approved referrer rewards.
- **Vehicle discovery:** controlled EV catalogue discovery, CSV import and draft-to-publication workflow.
- **WhatsApp:** shared inbox, multi-number routing, AI/human handling, broker registration, consent, vehicle requests, private broker distribution, templates and delivery-status tracking.
- **EV charging:** normalized station data and optional provider synchronization.

## Architecture

- Node.js 22.5+ / Express / TypeScript.
- Public and admin frontends use HTML, CSS and vanilla JavaScript.
- SQLite is the local-development default; PostgreSQL is used when explicitly selected or on a real deployment.
- Supabase PostgreSQL is the production database target; Supabase Storage provides durable image storage.
- Vercel serves the production application and scheduled cron workers.
- Meta WhatsApp Cloud API provides official WhatsApp messaging.
- Gemini or OpenAI can power the website and WhatsApp AI assistant.

The database schema is shared between SQLite and PostgreSQL through `engineSql()`. Do not point a local development process at production Supabase. Production migrations are additive and must be reviewed, backed up and explicitly approved before application.

## Local development

Requirements: Node.js 22.5+ and npm.

```bash
npm ci
cp .env.example .env
npm run dev
```

Open `http://localhost:3000` and `http://localhost:3000/admin`.

The local default database is SQLite. To use a disposable local PostgreSQL instance for verification, set `DB_ENGINE=postgres` and `TEST_DATABASE_URL` only in the isolated test shell as described in `docs/POSTGRES-VERIFICATION.md`. Never use production credentials for tests.

## Verification commands

```bash
npm test
npm run typecheck
npm run build
npm run test:postgres
# On Windows, run the complete local gate with: powershell -ExecutionPolicy Bypass -File .\scripts\verify-local.ps1
```

`npm run test:postgres` requires a disposable loopback PostgreSQL database through `TEST_DATABASE_URL`. The test configuration rejects Supabase and non-loopback targets unless explicitly allowlisted. It is not a production migration command.

## WhatsApp Business Cloud API setup

### Meta configuration

1. Create or select a Meta app and add the WhatsApp product.
2. Connect a dedicated test WhatsApp Business number first.
3. Create a System User access token with `whatsapp_business_messaging` and `whatsapp_business_management`. If multiple numbers are used, the token must have access to every configured WABA/phone number.
4. Set the server environment variables below.
5. In Meta Webhooks, use:
   - Callback URL: `https://YOUR-DOMAIN/api/whatsapp/webhook`
   - Verify token: the exact `WA_VERIFY_TOKEN` value
   - Subscribe to the **`messages`** field. Meta includes inbound messages and message-status updates in this field; do not configure a separate `message_status` field.
6. Complete GET webhook verification and test a signed POST using the dedicated test number.
7. In Admin → WhatsApp, register both Phone Number IDs with their WABA ID and assigned employee, then select **Verify with Meta** for each number.
8. Select **Sync from Meta** in the template panel and confirm the required templates show `APPROVED` before sending outside the 24-hour window.

### Required environment variables

```dotenv
WA_ACCESS_TOKEN=...
WA_VERIFY_TOKEN=...
WA_APP_SECRET=...
WA_API_VERSION=v26.0
WA_API_TIMEOUT_MS=15000
```

Optional (embedded signup / token hardening):

```dotenv
WA_META_APP_ID=...
WA_META_APP_SECRET=...
WA_EMBEDDED_SIGNUP_CONFIG_ID=...
WA_TOKEN_ENCRYPTION_KEY=<32-byte key, base64/base64url/hex; server-side only>
WA_TOKEN_ENCRYPTION_KEY_ID=primary
# WA_TOKEN_ENCRYPTION_KEYS_JSON={"primary":"<key>","prev":"<old-key>"}  # rotation
```

`WA_PHONE_NUMBER_ID` is an optional single-number fallback. For CRM multi-number use, register each number in the admin WhatsApp Numbers section, then use **Verify with Meta** before the number is treated as connected; conversations and vehicle requests carry their selected `phone_number_id`. One `WA_ACCESS_TOKEN` is shared across configured numbers, so verify that its Meta permissions cover all of them. The current shared template registry expects both numbers to belong to the same WABA.

For the Embedded Signup flow and token-at-rest handling, see `docs/WHATSAPP-EMBEDDED-SIGNUP.md`. New Meta access tokens are encrypted at rest (AES-256-GCM) when `WA_TOKEN_ENCRYPTION_KEY` is configured; legacy plaintext tokens remain readable until migrated with `scripts/migrate-whatsapp-token-encryption.ts`. Never commit real secrets.

`WA_APP_SECRET` is mandatory in production. The webhook validates `X-Hub-Signature-256` against the exact raw request body and fails closed when the secret is missing or the signature is invalid.

### Messaging and consent rules

- A broker's application approval is not WhatsApp consent.
- Only approved brokers with explicit opt-in can receive vehicle requests.
- `STOP` opts the customer out; `START` records explicit re-consent for a matched customer.
- Free-form messages are allowed only within the 24-hour customer-service window. Outside it, the system sends an approved template payload; it never falls back to free-form text.
- The owner can use **Sync from Meta** in the WhatsApp template panel to refresh the local registry from the registered WABA. The sync requires `whatsapp_business_management`; only Meta `APPROVED` templates using supported positional BODY text parameters remain sendable. Dynamic header/button/media/carousel templates stay non-sendable until their payload formats are implemented. Non-approved, paused, disabled or missing templates fail closed.
- A distribution, webhook event or manual reply with an uncertain send outcome is marked `AMBIGUOUS` and is not automatically resent. Manual text/template replies use idempotency keys; the owner must review the inbox and Meta delivery evidence before closing an uncertain send.
- The durable inbound webhook queue stores the signed payload before acknowledging it. Duplicate payloads and message WAMIDs are deduplicated. Expired processing leases become `AMBIGUOUS`, never automatic replays.

### Cron requirements

`CRON_SECRET` must be set in production. Vercel sends it as `Authorization: Bearer <secret>` to scheduled routes.

The current schedules include charging, discovery, broker distribution recovery and durable inbound webhook recovery. The one-minute WhatsApp webhook recovery schedule and ten-minute broker distribution schedule require a Vercel plan that supports these frequencies (currently Pro). Confirm the active plan and cron execution logs before enabling live traffic.

## Supabase and Vercel deployment

### Required production configuration

At minimum, configure:

```dotenv
NODE_ENV=production
ADMIN_PASSWORD=<strong unique password>
SESSION_SECRET=<long random secret>
DATABASE_URL=<Supabase PostgreSQL connection string>
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<server-only service role key>
CRON_SECRET=<long random secret>
WA_ACCESS_TOKEN=<Meta system-user token>
WA_VERIFY_TOKEN=<random webhook verification token>
WA_APP_SECRET=<Meta app secret>
WA_API_VERSION=v26.0
WA_API_TIMEOUT_MS=15000
```

Also configure the chosen AI provider key if AI replies are enabled. `WA_PHONE_NUMBER_ID` is optional when each WhatsApp number is registered in the CRM database.

### Storage buckets

Create these buckets in Supabase Storage:

- `cars` — public vehicle photos.
- `hero` — public homepage/hero photos.
- `offers` — private dealer-offer photos; access uses short-lived signed URLs.

Production uploads are refused if persistent Supabase Storage is not configured; the application does not silently fall back to ephemeral `/tmp` storage.

### Production migration and release gate

Do not deploy new schema-dependent code before reviewing and applying its additive DDL. Before any production migration:

1. Review the exact DDL and dependency order.
2. Confirm the production schema with read-only checks.
3. Take a Supabase backup/PITR checkpoint.
4. Apply the migration in an owner-approved maintenance window.
5. Verify schema, health, storage, cron and Meta webhook configuration.
6. Deploy only after the migration and release gates are explicitly approved.

No script in this repository should be used to run a production migration without the owner's approval.

## Security notes

- Never commit `.env`, access tokens, database URLs, service-role keys, session secrets, local databases or customer exports.
- Do not expose Supabase service-role credentials in browser code.
- Dealer offers and their photos are private CRM data.
- Broker contact details and replies are private per-recipient data; brokers must never see other brokers' details or offers.
- Employee access is role-scoped. Owner-only approvals and broker-distribution decisions remain restricted.
- If credentials were included in an uploaded archive or shared outside their intended secret store, rotate them before connecting production services.

## Key directories

```text
src/
  app.ts                  Express app and route registration
  routes/                 HTTP routes and authorization
  services/               AI, WhatsApp, distribution and business logic
  db/                     SQLite/PostgreSQL drivers, DDL and repositories
  lib/                    storage, sessions, validation and utilities
  tests/                  unit, API, security and PostgreSQL tests
public/
  index.html              Public website
  admin/                  Admin workspace
  js/ css/ images/        Frontend assets
api/index.js              Vercel serverless entry
vercel.json               Vercel build, rewrite and cron configuration
.env.example              Environment-variable template (no real secrets)
docs/                     Setup, architecture and verification reports
```

## Current project readiness

See `docs/PROJECT-AUDIT-AND-IMPLEMENTATION-TRACKER.md` for the active completion tracker and the evidence/limitations of the current working pass. Local tests and PostgreSQL verification must be rerun after dependency installation before release. Live Meta testing, production DDL, commit, push and deployment are separate owner-approved gates.
