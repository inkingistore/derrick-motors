# Database

## Engines

- **SQLite** is the local development default (`data/db.sqlite`).
- **PostgreSQL** is used when explicitly selected/configured; Supabase PostgreSQL is the production target.
- Schema/DDL is maintained to work across engines via shared DB helpers (`engineSql()`/DDL paths). Do not use production DB credentials for local tests.

## Local DB file

- `data/db.sqlite` is currently tracked as the local development database file.
- It contains small local/test records (not a production dataset) and should be kept as the tracked project DB unless intentionally replaced by an approved migration/reset workflow.
- Do not commit secrets; do not point local dev/test runs at production Supabase.

## WhatsApp number/token fields

`employee_whatsapp_numbers` (see `src/db/whatsapp-ddl.ts` / `src/db/whatsapp-schema.ts`) includes:

- `phone_number_id`, `waba_id`, `display_number`, employee assignment
- status fields: `connection_status`, `verification_status`, `cloud_api_registered`
- `meta_access_token` (TEXT)

### Token-at-rest format

- New values are stored as AES-256-GCM envelopes: `enc:v1:<keyId>:<ivB64>:<tagB64>:<ciphertextB64>`.
- Encryption key is supplied by environment/secret manager (`WA_TOKEN_ENCRYPTION_KEY`, optional `WA_TOKEN_ENCRYPTION_KEY_ID`, optional `WA_TOKEN_ENCRYPTION_KEYS_JSON` for rotation).
- Legacy plaintext values are still readable by backend code for backward compatibility.
- Missing key behavior: existing plaintext can still be read; new token writes/migrations fail closed with a clear error.

## Migration / rollback

- Safe local/operator migration helper: `scripts/migrate-whatsapp-token-encryption.ts`.
  - Encrypts only legacy plaintext `meta_access_token` rows.
  - Idempotent; does not overwrite already-encrypted values.
  - Does not print token values.
- No production migration has been executed by this consolidation.
- Rollback/recovery: restore DB backup if needed; keep previous key available in `WA_TOKEN_ENCRYPTION_KEYS_JSON` during rotation. Do not delete/blank tokens as a rollback.

## Compatibility notes

- No destructive schema change was required for token encryption (existing TEXT column stores envelope).
- Before production migration: backup DB, provision keys, run migration in controlled environment, validate decrypt/read/send paths.
