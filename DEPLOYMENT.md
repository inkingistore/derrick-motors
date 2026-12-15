# Deployment

## Environments

- **Local/dev:** Node 22.5+, SQLite by default, `.env` locally (never commit).
- **Production target:** Vercel app + Supabase PostgreSQL + Supabase Storage + Meta WhatsApp Cloud API.

## Required production configuration (minimum)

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

## WhatsApp embedded signup / token encryption vars

```dotenv
WA_META_APP_ID=<Meta app id>
WA_META_APP_SECRET=<Meta app secret>
WA_EMBEDDED_SIGNUP_CONFIG_ID=<embedded signup config id>
WA_TOKEN_ENCRYPTION_KEY=<32-byte key, base64/base64url/hex>
WA_TOKEN_ENCRYPTION_KEY_ID=primary
# WA_TOKEN_ENCRYPTION_KEYS_JSON={"primary":"...","previous":"..."}
```

Rules:
- Store keys only in secret manager / deployment env; never in DB, logs, or frontend.
- Rotate by adding the new key as active and keeping old keys in `WA_TOKEN_ENCRYPTION_KEYS_JSON` until migration/re-encrypt is complete.
- If key is missing, new token writes fail closed; existing plaintext rows remain readable until migrated.

## Pre-deploy checklist

1. Run local gates (`tsc`, build, vitest, playwright as applicable).
2. Review additive DB changes; backup production DB before any migration.
3. Provision WhatsApp token encryption keys.
4. Run `scripts/migrate-whatsapp-token-encryption.ts` in controlled environment after backup.
5. Confirm Meta webhook callback/signature, cron secret, and WA template/permissions.
6. Deploy only after explicit approval.

## Post-deploy validation

- Admin login and WhatsApp settings load.
- Existing WhatsApp numbers still readable; no token exposure in APIs/logs.
- Embedded signup connects a test number (real Meta test only when approved).
- Webhook receives signed events; send/template/consent/window rules behave as expected.
- Cron routes require `CRON_SECRET` and execute on schedule.

## Rollback

- Revert app deployment to previous release.
- Keep previous encryption key available for decryption during rollback window.
- Restore DB backup only when necessary and approved; do not run destructive cleanup.
