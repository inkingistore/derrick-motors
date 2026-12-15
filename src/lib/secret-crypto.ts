import crypto from 'node:crypto';

/**
 * Authenticated encryption for secrets stored in the database.
 *
 * Envelope format (single DB column, no DB-stored key material):
 *   enc:v1:<keyId>:<ivB64>:<tagB64>:<ciphertextB64>
 *
 * Keys come from environment/secret management:
 *   WA_TOKEN_ENCRYPTION_KEY       = 64-char hex or base64 of 32 bytes (active key)
 *   WA_TOKEN_ENCRYPTION_KEY_ID    = short label for the active key
 *   WA_TOKEN_ENCRYPTION_KEYS_JSON = {"keyId":"<hex-or-base64-32-bytes>", ...} (rotation/old keys)
 *
 * Decryption is backend-only. PINs, authorization codes, tokens and keys are never logged here.
 */
const PREFIX = 'enc';
const VERSION = 'v1';
const ALGO = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

const DEFAULT_KEY_ID = 'default';

function parseKeyValue(raw: string): Buffer {
  const value = String(raw || '').trim();
  if (!value) throw new Error('Encryption key is empty');
  if (/^[0-9a-fA-F]{64}$/.test(value)) return Buffer.from(value, 'hex');
  try {
    const decoded = Buffer.from(value, 'base64');
    if (decoded.length === 32) return decoded;
  } catch {
    // fall through to explicit error
  }
  // UTF-8 fallback only when it is exactly 32 bytes (not recommended, but avoids surprises)
  const utf8 = Buffer.from(value, 'utf8');
  if (utf8.length === 32) return utf8;
  throw new Error('Encryption key must be 32 bytes (64-char hex or base64 of 32 bytes)');
}

function parseKeyRing(): Map<string, Buffer> {
  const ring = new Map<string, Buffer>();
  const active = String(process.env.WA_TOKEN_ENCRYPTION_KEY || '').trim();
  const activeId = String(process.env.WA_TOKEN_ENCRYPTION_KEY_ID || DEFAULT_KEY_ID).trim() || DEFAULT_KEY_ID;
  if (active) ring.set(activeId, parseKeyValue(active));

  const json = String(process.env.WA_TOKEN_ENCRYPTION_KEYS_JSON || '').trim();
  if (json) {
    let parsed: unknown;
    try { parsed = JSON.parse(json); } catch { throw new Error('WA_TOKEN_ENCRYPTION_KEYS_JSON must be valid JSON'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('WA_TOKEN_ENCRYPTION_KEYS_JSON must be an object');
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== 'string' || !value.trim()) continue;
      const keyId = id.trim();
      if (!keyId) continue;
      // Active key wins if the same id appears in both places.
      if (!ring.has(keyId)) ring.set(keyId, parseKeyValue(value));
    }
  }
  return ring;
}

function getActiveKey(): { id: string; key: Buffer } {
  const active = String(process.env.WA_TOKEN_ENCRYPTION_KEY || '').trim();
  if (!active) throw new Error('WA_TOKEN_ENCRYPTION_KEY is not configured');
  const id = String(process.env.WA_TOKEN_ENCRYPTION_KEY_ID || DEFAULT_KEY_ID).trim() || DEFAULT_KEY_ID;
  return { id, key: parseKeyValue(active) };
}

export function hasSecretEncryptionKey(): boolean {
  try { getActiveKey(); return true; } catch { return false; }
}

export function isEncryptedSecret(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(`${PREFIX}:${VERSION}:`);
}

/** Encrypt a secret for DB storage. Requires an active key from environment/secret management. */
export function encryptSecret(plaintext: string): string {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new Error('Cannot encrypt an empty secret');
  }
  const { id, key } = getActiveKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [PREFIX, VERSION, id, iv.toString('base64'), tag.toString('base64'), ciphertext.toString('base64')].join(':');
}

/** Alias used by the DB layer. Never writes plaintext for new secrets. */
export function encryptSecretForStorage(plaintext: string): string {
  return encryptSecret(plaintext);
}

/**
 * Decrypt a stored secret. Backend-only; callers must never return the value through APIs or logs.
 * - null/empty => null
 * - enc:v1:... => decrypt with active/rotation key (authenticated)
 * - unprefixed legacy value => returned unchanged so existing numbers keep working until migration
 */
export function decryptSecret(stored: string | null | undefined): string | null {
  if (stored === null || stored === undefined) return null;
  if (stored === '') return null;
  if (!isEncryptedSecret(stored)) return stored; // legacy plaintext; no silent break

  const parts = String(stored).split(':');
  // enc:v1:<keyId>:<ivB64>:<tagB64>:<ciphertextB64>
  if (parts.length !== 6 || parts[0] !== PREFIX || parts[1] !== VERSION) {
    throw new Error('Unsupported encrypted secret format');
  }
  const [, , keyId, ivB64, tagB64, ctB64] = parts;
  const ring = parseKeyRing();
  const key = ring.get(keyId);
  if (!key) throw new Error(`No decryption key configured for key id: ${keyId}`);

  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(ctB64, 'base64');
  if (iv.length !== IV_BYTES) throw new Error('Invalid encrypted secret IV');
  if (tag.length !== TAG_BYTES) throw new Error('Invalid encrypted secret tag');

  const decipher = crypto.createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}

/**
 * Migrate a legacy plaintext value to encrypted storage when a key is configured.
 * Encrypted values are returned unchanged. Missing key reports needsKey=true (no silent data loss).
 */
export function migrateSecretForStorage(stored: string | null | undefined): { value: string | null; migrated: boolean; needsKey: boolean } {
  if (stored === null || stored === undefined || stored === '') return { value: stored ?? null, migrated: false, needsKey: false };
  if (isEncryptedSecret(stored)) return { value: stored, migrated: false, needsKey: false };
  if (!hasSecretEncryptionKey()) return { value: stored, migrated: false, needsKey: true };
  return { value: encryptSecret(stored), migrated: true, needsKey: false };
}

/** Metadata for diagnostics only; never returns key material or plaintext. */
export function encryptedSecretMetadata(stored: string | null | undefined): { encrypted: boolean; version: string | null; keyId: string | null; legacyPlaintext: boolean } {
  if (stored === null || stored === undefined || stored === '') {
    return { encrypted: false, version: null, keyId: null, legacyPlaintext: false };
  }
  if (!isEncryptedSecret(stored)) return { encrypted: false, version: null, keyId: null, legacyPlaintext: true };
  const parts = String(stored).split(':');
  return { encrypted: true, version: parts[1] || null, keyId: parts[2] || null, legacyPlaintext: false };
}
