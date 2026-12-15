# Architecture

## Overview

Derrick Motors is a Node.js/Express TypeScript application with a static public/admin frontend (`public/`) and a server-rendered/API backend (`src/`).

- **Public site:** EV inventory, vehicle details, financing, charging, lead capture.
- **Admin workspace:** CRM, inventory, leads/customers, tasks, finance, WhatsApp inbox, settings.
- **APIs:** Express routes under `src/routes/`.
- **Services:** business logic under `src/services/`.
- **DB layer:** shared schema/DDL/helpers under `src/db/` with SQLite/PostgreSQL engine selection.

## Key modules

- **CRM/customers/leads:** customers, assignments, follow-ups, loan applications, source/referrer approvals.
- **Inventory/discovery:** cars, vehicle models, physical vehicles, dealer offers, controlled EV discovery/import.
- **Finance:** contracts, commissions, receipts, payouts, referrer rewards.
- **WhatsApp:** shared inbox, multi-number routing, webhook processing, templates, broker registration/consent, vehicle-request distribution, AI/human handoff.
- **Charging:** normalized station data and optional provider sync.

## WhatsApp Embedded Signup flow (current)

1. Admin opens WhatsApp Settings and clicks **Connect with Meta** (`public/admin/admin.js`).
2. Frontend loads config from `GET /api/whatsapp/embedded-signup/config`.
3. Meta FB.login returns an auth code (`whatsapp_embedded_signup`).
4. Frontend posts code + selected employee assignment to `POST /api/whatsapp/numbers/embedded-signup/complete`.
5. Backend (`src/services/whatsapp.ts`, `src/routes/whatsapp.ts`) exchanges code for a business token, reads/debugs token metadata, resolves WABA/phone number details, subscribes the app to the WABA, stores the number mapping, and marks it connected.
6. Webhook `account_update` events are logged/processed for observability (`src/services/whatsapp-webhook-processor.ts`).

## WhatsApp token handling

- `meta_access_token` is stored in `employee_whatsapp_numbers`.
- `src/lib/secret-crypto.ts` provides AES-256-GCM envelope encryption (`enc:v1:<keyId>:<iv>:<tag>:<ciphertext>`).
- `src/db/employee-whatsapp-numbers.ts` encrypts on write, decrypts only through backend-only accessors, and sanitizes API shapes.
- Routes/services must not return or log raw tokens.

## Data/storage

- Local dev default: SQLite (`data/db.sqlite`, tracked local dev DB).
- Deployment target: PostgreSQL/Supabase when configured.
- Supabase Storage for durable images.
- Vercel for app/cron deployment.

## Safety boundaries

- No production credentials in local test runs.
- Additive DB changes only; review/backup before production migration.
- Webhook signature verification fails closed in production.
- WhatsApp send paths must respect consent, 24-hour window/template rules, and idempotency/ambiguity safeguards.
