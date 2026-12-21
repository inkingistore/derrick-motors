# WhatsApp Embedded Signup (Meta) — Server Prep & Manual Checklist

This repo now includes **server-side preparation** for Meta WhatsApp Embedded Signup. It does **not** complete the Meta App Dashboard / Business verification flow for you, and it does **not** add the frontend Facebook Login / Embedded Signup dialog.

## What the code supports

- **Token code exchange** (`exchangeEmbeddedSignupTokenCode` in `src/services/whatsapp.ts`)
  - Exchanges an Embedded Signup `code` for a business access token via:
    - `GET {WA_GRAPH_BASE_URL|https://graph.facebook.com}/{WA_VERSION}/oauth/access_token?client_id=...&client_secret=...&code=...`
  - Required env/config: `WA_APP_ID`, `WA_APP_SECRET` (or pass `appId`/`appSecret` explicitly).

- **WABA app subscription** (`subscribeWhatsAppBusinessAccountToApp` in `src/services/whatsapp.ts`)
  - Subscribes the app to a WhatsApp Business Account via:
    - `POST {WA_GRAPH_BASE_URL|https://graph.facebook.com}/{WA_VERSION}/{WABA_ID}/subscribed_apps` with `Authorization: Bearer <accessToken>`
  - Use the business access token returned by the code exchange.

- **Cloud API number registration** (`registerWhatsAppNumber` in `src/services/whatsapp.ts`)
  - Existing endpoint now accepts an optional `accessToken` (falls back to `WA_ACCESS_TOKEN`).
  - Still requires the 6-digit PIN chosen during Embedded Signup / registration.

- **Webhook account_update parsing** (`extractWhatsAppAccountUpdateEvents` / `parseWhatsAppAccountUpdateWebhook` in `src/services/whatsapp.ts`)
  - Parses `object: "whatsapp_business_account"` webhook payloads with `changes[].field == "account_update"`.
  - Webhook processor logs `PARTNER_ADDED` / `PARTNER_REMOVED` as activity events (`whatsapp_account_partner_added` / `whatsapp_account_partner_removed`) on the webhook event subject.

## Phase 1 coexistence foundation (local code only)

Business App + Cloud API Coexistence support is **feature-gated** by `WA_COEXISTENCE_ENABLED` (default `false`). Existing standalone onboarding is unchanged when the flag is off. The Embedded Signup session format is selected by `WA_EMBEDDED_SIGNUP_VERSION` (`v4` default, `v5` opt-in only after Meta configuration compatibility is established).

When enabled, the server parses version-specific Embedded Signup session responses, subscribes the additional coexistence webhook fields (`history`, `smb_app_state_sync`, `smb_message_echoes`, `account_update`, `messages`), and records only Meta-confirmed evidence. A PIN is never submitted for a `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` session unless Meta's own phone-number response fails to confirm Business App + `CLOUD_API` coexistence; in that case onboarding fails closed and no number becomes ready.

Explicit onboarding states are stored per number (`standalone_cloud_api`, `business_app_active`, `coexistence_onboarding_pending`, `coexistence_active`, `migration_registration_required`, `disconnected`, `error_needs_owner_action`). Coexistence state is never inferred from a phone number, token, or user input. Manual Cloud API registration is blocked for coexistence/recovery states because no Phase 1 documented recovery path exists.

Webhook groundwork classifies history, message echoes, contact sync, and lifecycle events. History/echo messages are persisted with exact `phoneNumberId` provenance and deduplicated by WAMID, but never trigger AI or outbound sends. Offboard/remove lifecycle events fail readiness closed for coexistence rows only.

The live AI/send path is restricted to `changes[].field === "messages"`. Non-live containers (including a `value.messages` array attached to a `history` media follow-up) are stripped before the legacy handler runs. The admin `postMessage` listener accepts Embedded Signup session events only from `facebook.com`/`www.facebook.com`/`web.facebook.com` and rejects same-window or synthetic events. The webhook route uses a bounded 4mb JSON limit for large history chunks; all other JSON routes stay at 512kb.

Recognized-but-malformed coexistence payloads are parked as `AMBIGUOUS` with fixed issue codes only; no payload text is logged. Valid history outcomes are stored as safe per-number sync statuses (`complete`, `declined` for Meta error `2593109`, `needs_owner_action` for other numeric errors) and shown in the owner's number list with missing-step guidance. Onboarding transitions are conditional on the observed state so a concurrent transition cannot be overwritten. Removed contact mappings are deleted; no contact content is stored.

## Manual Meta App Dashboard settings / approvals (human action required)

These must be completed/reviewed by a human with Meta Business/App access. Do **not** assume they are approved because code exists.

1. **Meta App type / product setup**
   - App must be the correct type for WhatsApp (Business app) and have **WhatsApp** product added.
   - Embedded Signup / WhatsApp onboarding must be enabled for the app (Tech Provider / Embedded Signup configuration in the WhatsApp Manager / App Dashboard as applicable).

2. **Permissions (may require App Review / advanced access)**
   - `whatsapp_business_management` — manage WABA assets / onboarding.
   - `whatsapp_business_messaging` — send/receive WhatsApp messages.
   - `business_management` may be required depending on the onboarding flow/setup.
   - Request/obtain the appropriate access level (advanced access / App Review) before production onboarding.

3. **Embedded Signup configuration**
   - Create/configure an Embedded Signup configuration in Meta (WhatsApp > Embedded Signup / Configuration).
   - Ensure the configuration requests the required permissions and features for your flow.
   - The frontend launch (FB.login / Embedded Signup) must return the auth `code` (and WABA/phone metadata) to the backend for exchange.

4. **OAuth / redirect / domain settings**
   - Configure valid OAuth redirect URIs / allowed domains as required by the Embedded Signup flow.
   - Ensure the app ID/secret used by the server match the configured app.

5. **Webhooks**
   - Subscribe the app to WhatsApp webhooks and verify the callback URL/token (`WA_WEBHOOK_VERIFY_TOKEN`).
   - Ensure webhook fields include at least `messages` and `account_update` (and `message_template_status_update` if template status sync is needed).
   - The server must be reachable by Meta over HTTPS for production.

6. **Business verification / access**
   - Meta Business verification and WhatsApp business/account display-name/phone verification may be required before production use.
   - Phone number registration still requires the 6-digit PIN flow.

7. **Token handling / security (operational)**
   - Exchanged access tokens are persisted only after authenticated encryption (AES-256-GCM) in `employee_whatsapp_numbers.meta_access_token`.
   - Encryption keys must come from environment/secret management, never from the database.
   - Do not log secrets/tokens/PINs/codes/keys. Rotate secrets if exposed.

## Token encryption at rest (implemented)

- Algorithm: AES-256-GCM (authenticated encryption), random 12-byte IV, 16-byte auth tag.
- Envelope: `enc:v1:<keyId>:<ivB64>:<tagB64>:<ciphertextB64>` stored in the existing `meta_access_token` TEXT column.
- Active key env:
  - `WA_TOKEN_ENCRYPTION_KEY` — 64-char hex or base64 of exactly 32 bytes
  - `WA_TOKEN_ENCRYPTION_KEY_ID` — short key label (default `default`)
- Rotation/old keys env: `WA_TOKEN_ENCRYPTION_KEYS_JSON` — JSON object mapping key id → 32-byte hex/base64 key. Active key wins for duplicate ids.
- Decryption is backend-only via `employeeWhatsAppNumbers.getDecryptedMetaAccessToken*()`. API-facing shapes expose only `metaAccessTokenStored: boolean`; decrypted values and raw ciphertext are never returned through APIs.
- New token writes fail closed when no encryption key is configured (no silent plaintext writes).
- Legacy plaintext values remain readable (decryptSecret returns them unchanged) so existing numbers are not silently broken.

### Migration strategy (operator-run, local/test only helper provided)

- Run `WA_TOKEN_ENCRYPTION_KEY=<key> npx tsx scripts/migrate-whatsapp-token-encryption.ts`.
- Helper encrypts only legacy plaintext values in place; already encrypted values are untouched; idempotent.
- If key is missing/invalid, helper reports `needsKey` and leaves plaintext untouched (no destructive rollback).
- Backward-compatible rollback: old application code can still read plaintext legacy values; encrypted values require the key and current code. Keep a DB backup before running any migration.
- Production migration/rollback must be performed by an operator with approved secret management and backup procedures; this repo change does not run production migrations.

## Local/dev env vars (names)

- `WA_APP_ID`
- `WA_APP_SECRET`
- `WA_ACCESS_TOKEN` (system/user token fallback; optional when passing explicit token)
- `WA_WEBHOOK_VERIFY_TOKEN`
- `WA_GRAPH_BASE_URL` (defaults to `https://graph.facebook.com`; production must use that origin)
- `WA_VERSION` (if used by existing config; service defaults to the configured Graph version constant)
- `WA_TOKEN_ENCRYPTION_KEY`, `WA_TOKEN_ENCRYPTION_KEY_ID`, `WA_TOKEN_ENCRYPTION_KEYS_JSON` (token encryption at rest)

## Expected manual onboarding sequence (high level)

1. Human completes Meta dashboard/app review/embedded signup configuration.
2. Frontend runs Embedded Signup and receives auth `code` (+ selected WABA/phone IDs).
3. Backend exchanges `code` for access token (`exchangeEmbeddedSignupTokenCode`).
4. Backend subscribes app to WABA (`subscribeWhatsAppBusinessAccountToApp`).
5. Backend stores the token encrypted, verifies number, registers with PIN (`registerWhatsAppNumber`, optional explicit token), connects.
6. Webhooks receive `account_update` / `messages`; server parses and records partner events.

## Not implemented / intentionally out of scope

- No production config changes, migrations, or Meta API calls from tests (tests mock fetch).
- No automatic App Review / permission approval (manual).
- No production secret-management integration (keys are read from env vars only).
