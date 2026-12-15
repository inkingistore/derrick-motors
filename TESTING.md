# Testing

## Local verification commands

```bash
npm test
npm run typecheck   # or: npx tsc --noEmit
npm run build
npm run test:e2e
npm run test:postgres   # requires disposable loopback TEST_DATABASE_URL
```

On Windows, the full local gate can be run with:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-local.ps1
```

## Current automated coverage (relevant)

- **Unit/integration (Vitest):** routing, WhatsApp AI/guardrails, webhook processing, broker distribution, CRM/contracts/finance, and WhatsApp embedded signup/token crypto.
- **Token crypto tests:** `src/tests/secret-crypto.test.ts` covers encrypt/decrypt round-trip, tampering/wrong-key failure, missing-key behavior, key rotation, and legacy plaintext migration helper behavior.
- **Embedded signup tests:** `src/tests/whatsapp-embedded-signup.test.ts`, `src/tests/whatsapp-embedded-signup-route.test.ts` cover config/flow, route completion, DB encrypted storage, and no-token API exposure.
- **E2E (Playwright):** admin login, WhatsApp inbox desktop/tablet/mobile layout screenshots, note/takeover/transfer details-pane interactions, and attachment no-upload file-chooser behavior.

## Latest local consolidation results (2026-03-17)

- `npx tsc --noEmit` PASS
- `npm run build` PASS
- `npx vitest run` (WhatsApp-focused set) PASS: 9 files, 67 tests
- `npx vitest run` (full) PASS: 71 files, 941 tests
- `npx playwright test --reporter=line` PASS: 11 passed, 0 failed, 0 skipped, 0 flaky

## Test data / safety

- Use local SQLite/default test setup; do not point tests at production Supabase.
- `npm run test:postgres` must use a disposable loopback PostgreSQL database via `TEST_DATABASE_URL`.
- Playwright/E2E uses local test fixtures; no real Meta onboarding/OTP or real WhatsApp sends.
