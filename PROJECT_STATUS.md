# Project Status

Last consolidated: 2026-03-17 (local/test consolidation on `main`).

## Current state

- **Branch:** `main` (tracks `origin/main`).
- **Working product:** Derrick Motors public site + admin CRM workspace, WhatsApp inbox/routing, broker distribution, vehicle requests, finance, EV charging/discovery modules.
- **WhatsApp Embedded Signup (local/test):** admin UI launches Meta Embedded Signup, backend exchanges the code for a business token, stores the connected WABA/phone number mapping, subscribes the app to the WABA, and marks the number connected. Manual Meta setup/approval is still required (see `docs/WHATSAPP-EMBEDDED-SIGNUP.md`).
- **WhatsApp token security (local/test):** Meta access tokens are encrypted at rest with AES-256-GCM (`enc:v1:...`) when `WA_TOKEN_ENCRYPTION_KEY` is configured. Decryption happens only inside authorized backend services; APIs return `metaAccessTokenStored`/`metaAccessToken: null` and never expose raw tokens/ciphertext. Legacy plaintext rows remain readable for compatibility; new writes fail closed when no key is configured.

## Verified locally (this consolidation)

- `npx tsc --noEmit` — PASS
- `npm run build` — PASS
- WhatsApp-focused Vitest — PASS (9 files, 67 tests)
- Full Vitest — PASS (71 files, 941 tests)
- Playwright E2E — PASS (11/11, 0 failed, 0 skipped, 0 flaky)

## Not production-ready / blocked

- Real Meta Embedded Signup app review/permissions, real business phone ownership/OTP, and production webhook/business verification are manual/external.
- Production secret-manager provisioning/rotation for `WA_TOKEN_ENCRYPTION_KEY(_ID/_KEYS_JSON)` is not configured.
- No production DB backup/migration has been run for existing plaintext WhatsApp tokens.
- No production deployment/validation performed.
- `data/db.sqlite` is a tracked local development DB (small local/test records). It must not be treated as production data and should not be replaced blindly.

## Safe next steps

1. Provision WhatsApp token encryption keys in the deployment secret manager.
2. Backup the target DB, then run `npx tsx scripts/migrate-whatsapp-token-encryption.ts` (or compiled equivalent) in a controlled environment.
3. Validate number read/decrypt and WhatsApp send paths with a test number.
4. Complete Meta app review/Embedded Signup permissions and real business number onboarding.
5. Deploy and validate webhook/cron/WhatsApp flows in production.
