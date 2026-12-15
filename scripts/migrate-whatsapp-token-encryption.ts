/**
 * Operator-run local helper (NOT a production migration runner).
 *
 * Encrypts any legacy plaintext employee_whatsapp_numbers.meta_access_token values in place.
 * Requires WA_TOKEN_ENCRYPTION_KEY in the environment. Existing encrypted values are untouched.
 *
 * Usage (local/test only):
 *   WA_TOKEN_ENCRYPTION_KEY=<32-byte-hex-or-base64> npx tsx scripts/migrate-whatsapp-token-encryption.ts
 */
import { ensureWhatsAppSchema } from '../src/db/whatsapp-schema';
import { employeeWhatsAppNumbers } from '../src/db/employee-whatsapp-numbers';

async function main() {
  ensureWhatsAppSchema();
  const result = await employeeWhatsAppNumbers.migrateAllStoredMetaAccessTokens();
  console.log(JSON.stringify({
    ok: result.needsKey === 0,
    totalLegacyTokens: result.total,
    migrated: result.migrated,
    needsKey: result.needsKey,
    note: result.needsKey > 0 ? 'Set WA_TOKEN_ENCRYPTION_KEY and rerun. Plaintext values were left untouched.' : 'Migration complete. No tokens or keys were printed.',
  }, null, 2));
}

main().catch((err) => {
  console.error('Token encryption migration failed:', (err as Error).message);
  process.exitCode = 1;
});
