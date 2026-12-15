import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  encryptedSecretMetadata,
  hasSecretEncryptionKey,
  isEncryptedSecret,
  migrateSecretForStorage,
} from '../lib/secret-crypto';

const KEY_HEX = '1'.repeat(64);
const KEY_HEX_2 = '2'.repeat(64);

describe('secret encryption (AES-256-GCM envelope)', () => {
  const keys = ['WA_TOKEN_ENCRYPTION_KEY', 'WA_TOKEN_ENCRYPTION_KEY_ID', 'WA_TOKEN_ENCRYPTION_KEYS_JSON'] as const;
  const prev: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of keys) prev[k] = process.env[k];
    process.env.WA_TOKEN_ENCRYPTION_KEY = KEY_HEX;
    process.env.WA_TOKEN_ENCRYPTION_KEY_ID = 'k1';
    delete process.env.WA_TOKEN_ENCRYPTION_KEYS_JSON;
  });

  afterEach(() => {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  });

  it('encrypts and decrypts a secret with authenticated encryption metadata', () => {
    const encrypted = encryptSecret('EAA-test-token');
    expect(encrypted).toMatch(/^enc:v1:k1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    expect(encrypted).not.toContain('EAA-test-token');
    expect(isEncryptedSecret(encrypted)).toBe(true);
    expect(encryptedSecretMetadata(encrypted)).toMatchObject({ encrypted: true, version: 'v1', keyId: 'k1', legacyPlaintext: false });
    expect(decryptSecret(encrypted)).toBe('EAA-test-token');
  });

  it('uses a fresh random IV for each encryption of the same plaintext', () => {
    const a = encryptSecret('same-token');
    const b = encryptSecret('same-token');
    expect(a).not.toBe(b);
    expect(decryptSecret(a)).toBe('same-token');
    expect(decryptSecret(b)).toBe('same-token');
  });

  it('rejects tampered ciphertext/tag/key id without returning plaintext', () => {
    const encrypted = encryptSecret('sensitive-token');
    const parts = encrypted.split(':');
    const tamperedCiphertext = [...parts];
    const raw = Buffer.from(tamperedCiphertext[5], 'base64');
    raw[0] = raw[0] ^ 0xff;
    tamperedCiphertext[5] = raw.toString('base64');
    expect(() => decryptSecret(tamperedCiphertext.join(':'))).toThrow();

    const tamperedTag = [...parts];
    const tag = Buffer.from(tamperedTag[4], 'base64');
    tag[0] = tag[0] ^ 0xff;
    tamperedTag[4] = tag.toString('base64');
    expect(() => decryptSecret(tamperedTag.join(':'))).toThrow();

    const wrongKeyId = [...parts];
    wrongKeyId[2] = 'unknown';
    expect(() => decryptSecret(wrongKeyId.join(':'))).toThrow(/No decryption key/);
  });

  it('supports key rotation via WA_TOKEN_ENCRYPTION_KEYS_JSON', () => {
    const encryptedWithOld = encryptSecret('old-token'); // k1 / KEY_HEX
    process.env.WA_TOKEN_ENCRYPTION_KEY = KEY_HEX_2;
    process.env.WA_TOKEN_ENCRYPTION_KEY_ID = 'k2';
    process.env.WA_TOKEN_ENCRYPTION_KEYS_JSON = JSON.stringify({ k1: KEY_HEX });
    expect(decryptSecret(encryptedWithOld)).toBe('old-token');
    expect(encryptedSecretMetadata(encryptedWithOld).keyId).toBe('k1');

    const encryptedWithNew = encryptSecret('new-token');
    expect(encryptedSecretMetadata(encryptedWithNew).keyId).toBe('k2');
    expect(decryptSecret(encryptedWithNew)).toBe('new-token');
  });

  it('fails closed when writing without a key and reports migration needs', () => {
    delete process.env.WA_TOKEN_ENCRYPTION_KEY;
    delete process.env.WA_TOKEN_ENCRYPTION_KEYS_JSON;
    expect(hasSecretEncryptionKey()).toBe(false);
    expect(() => encryptSecret('token')).toThrow(/not configured/);
    const migrated = migrateSecretForStorage('legacy-plaintext-token');
    expect(migrated).toEqual({ value: 'legacy-plaintext-token', migrated: false, needsKey: true });
    // Legacy plaintext remains readable so existing numbers do not break.
    expect(decryptSecret('legacy-plaintext-token')).toBe('legacy-plaintext-token');
    expect(encryptedSecretMetadata('legacy-plaintext-token').legacyPlaintext).toBe(true);
  });

  it('migrates legacy plaintext when a key is available and leaves encrypted values unchanged', () => {
    const migrated = migrateSecretForStorage('legacy-token');
    expect(migrated.migrated).toBe(true);
    expect(migrated.needsKey).toBe(false);
    expect(isEncryptedSecret(migrated.value || '')).toBe(true);
    expect(decryptSecret(migrated.value)).toBe('legacy-token');

    const again = migrateSecretForStorage(migrated.value);
    expect(again).toEqual({ value: migrated.value, migrated: false, needsKey: false });
  });

  it('never logs or exposes keys via metadata', () => {
    const encrypted = encryptSecret('top-secret-token');
    expect(JSON.stringify(encryptedSecretMetadata(encrypted))).not.toContain(KEY_HEX);
    expect(JSON.stringify(encryptedSecretMetadata(encrypted))).not.toContain('top-secret-token');
  });
});
