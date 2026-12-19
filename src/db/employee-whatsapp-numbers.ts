import { sql } from './connection';
import { decryptSecret, encryptSecretForStorage, migrateSecretForStorage } from '../lib/secret-crypto';

export interface EmployeeWhatsAppNumber {
  id: number;
  employeeId: number | null;
  phoneNumberId: string;
  wabaId: string | null;
  displayNumber: string;
  connectionStatus: 'pending' | 'connected' | 'disconnected' | 'suspended';
  verificationStatus: 'unverified' | 'verified' | 'failed';
  cloudApiRegistered: boolean;
  /** Internal flag only (never the secret value). True when a token is stored server-side. */
  metaAccessTokenStored: boolean;
  /** Never populated in API-facing shapes; kept for backward-compatible type surface. */
  metaAccessToken: null;
  connectedAt: string | null;
  disconnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type TokenStorePhase = 'encrypted' | 'updated';

/** Registration stages a number can be in (drives the admin UI states). */
export type WhatsAppNumberRegistrationState = 'local' | 'verified' | 'registered' | 'ready';

/** UI-facing stage label for a number row. */
export function numberRegistrationState(number: EmployeeWhatsAppNumber): WhatsAppNumberRegistrationState {
  // "Ready" means actually sendable via Cloud API (all three required).
  if (isNumberReadyForCloudApi(number)) return 'ready';
  // Registered for Cloud API but not yet connected in CRM.
  if (number.cloudApiRegistered) return 'registered';
  // Verified (including inconsistent connected-but-unregistered rows) so the
  // owner can complete/recover Cloud API registration without silent substitution.
  if (number.verificationStatus === 'verified') return 'verified';
  return 'local';
}

/** A number can only send through the WhatsApp Cloud API once verified and registered. */
export function isNumberReadyForCloudApi(number: EmployeeWhatsAppNumber): boolean {
  return number.connectionStatus === 'connected' && number.verificationStatus === 'verified' && number.cloudApiRegistered;
}

type Row = {
  id: number; employee_id: number | null; phone_number_id: string; waba_id: string | null; display_number: string;
  connection_status: string; verification_status: string; cloud_api_registered: number | null; meta_access_token: string | null;
  connected_at: string | null; disconnected_at: string | null;
  created_at: string; updated_at: string;
};

function shape(r: Row): EmployeeWhatsAppNumber {
  return {
    id: Number(r.id),
    employeeId: r.employee_id === null ? null : Number(r.employee_id),
    phoneNumberId: r.phone_number_id,
    wabaId: r.waba_id,
    displayNumber: r.display_number,
    connectionStatus: r.connection_status as EmployeeWhatsAppNumber['connectionStatus'],
    verificationStatus: r.verification_status as EmployeeWhatsAppNumber['verificationStatus'],
    cloudApiRegistered: r.cloud_api_registered === 1,
    metaAccessToken: null, // never expose the secret value through this shape
    metaAccessTokenStored: Boolean(String(r.meta_access_token || '').trim()),
    connectedAt: r.connected_at,
    disconnectedAt: r.disconnected_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export const employeeWhatsAppNumbers = {
  async get(id: number) {
    const row = await sql.get<Row>('SELECT * FROM employee_whatsapp_numbers WHERE id=?', [id]);
    return row ? shape(row) : null;
  },
  async getByPhoneNumberId(phoneNumberId: string) {
    const row = await sql.get<Row>('SELECT * FROM employee_whatsapp_numbers WHERE phone_number_id=?', [phoneNumberId]);
    return row ? shape(row) : null;
  },
  async listForEmployee(employeeId: number) {
    const rows = await sql.all<Row>('SELECT * FROM employee_whatsapp_numbers WHERE employee_id=? ORDER BY id DESC', [employeeId]);
    return rows.map(shape);
  },
  async listAll() {
    const rows = await sql.all<Row>('SELECT * FROM employee_whatsapp_numbers ORDER BY id DESC');
    return rows.map(shape);
  },
  async create(input: { employeeId: number | null; phoneNumberId: string; wabaId?: string | null; displayNumber: string }) {
    const id = await sql.insert(`INSERT INTO employee_whatsapp_numbers (employee_id, phone_number_id, waba_id, display_number, connection_status, verification_status)
      VALUES (?,?,?,?, 'pending', 'unverified')`, [input.employeeId, input.phoneNumberId, input.wabaId ?? null, input.displayNumber]);
    const row = await sql.get<Row>('SELECT * FROM employee_whatsapp_numbers WHERE id=?', [id]);
    if (!row) throw new Error('WHATSAPP_NUMBER_NOT_CREATED');
    return shape(row);
  },
  async markVerified(id: number) {
    // Meta verification only. The number stays 'pending' until it is
    // registered for the Cloud API and then connected, per the stages:
    // local -> verified -> registered -> ready.
    await sql.run(`UPDATE employee_whatsapp_numbers SET verification_status='verified', updated_at=${sql.nowExpr} WHERE id=?`, [id]);
    return this.get(id);
  },
  async markCloudApiRegistered(id: number) {
    await sql.run(`UPDATE employee_whatsapp_numbers SET cloud_api_registered=1, updated_at=${sql.nowExpr} WHERE id=?`, [id]);
    return this.get(id);
  },
  async markConnected(id: number) {
    await sql.run(`UPDATE employee_whatsapp_numbers SET connection_status='connected', connected_at=${sql.nowExpr}, updated_at=${sql.nowExpr} WHERE id=?`, [id]);
    return this.get(id);
  },
  async markReady(id: number) {
    await sql.run(`UPDATE employee_whatsapp_numbers SET connection_status='connected', verification_status='verified', cloud_api_registered=1, connected_at=${sql.nowExpr}, updated_at=${sql.nowExpr} WHERE id=?`, [id]);
    return this.get(id);
  },
  async markVerificationFailed(id: number) {
    await sql.run(`UPDATE employee_whatsapp_numbers SET connection_status='pending', verification_status='failed', updated_at=${sql.nowExpr} WHERE id=?`, [id]);
    return this.get(id);
  },
  async markDisconnected(id: number) {
    await sql.run(`UPDATE employee_whatsapp_numbers SET connection_status='disconnected', disconnected_at=${sql.nowExpr}, updated_at=${sql.nowExpr} WHERE id=?`, [id]);
    return this.get(id);
  },
  async updateWabaId(id: number, wabaId: string | null) {
    await sql.run(`UPDATE employee_whatsapp_numbers SET waba_id=?, updated_at=${sql.nowExpr} WHERE id=?`, [wabaId, id]);
    return this.get(id);
  },
  /** Decrypted secret for authorized backend Meta API calls only. Never return through APIs or logs. */
  async getDecryptedMetaAccessToken(id: number): Promise<string | null> {
    const row = await sql.get<Pick<Row, 'meta_access_token'>>('SELECT meta_access_token FROM employee_whatsapp_numbers WHERE id=?', [id]);
    return decryptSecret(row?.meta_access_token ?? null);
  },
  async getDecryptedMetaAccessTokenByPhoneNumberId(phoneNumberId: string): Promise<string | null> {
    const row = await sql.get<Pick<Row, 'meta_access_token'>>('SELECT meta_access_token FROM employee_whatsapp_numbers WHERE phone_number_id=?', [phoneNumberId]);
    return decryptSecret(row?.meta_access_token ?? null);
  },
  /**
   * Store encrypted token; fails closed if no encryption key is configured.
   * The optional phase callback is diagnostics-only and must never affect
   * persistence. Callers do not need a read-back: the UPDATE result is the
   * source of truth and a zero-row update is reported as an error.
   */
  async storeMetaAccessToken(
    id: number,
    token: string | null,
    onPhase?: (phase: TokenStorePhase, phaseDurationMs: number) => void,
  ): Promise<void> {
    const encryptionStarted = Date.now();
    const stored = token === null || token === '' ? null : encryptSecretForStorage(token);
    if (onPhase) {
      try { onPhase('encrypted', Date.now() - encryptionStarted); } catch { /* diagnostics are best-effort */ }
    }

    const updateStarted = Date.now();
    const result = await sql.run(`UPDATE employee_whatsapp_numbers SET meta_access_token=?, updated_at=${sql.nowExpr} WHERE id=?`, [stored, id]);
    if (result.changes !== 1) {
      const error: Error & { code?: string } = new Error('WHATSAPP_NUMBER_NOT_FOUND');
      error.code = 'WHATSAPP_NUMBER_NOT_FOUND';
      throw error;
    }
    if (onPhase) {
      try { onPhase('updated', Date.now() - updateStarted); } catch { /* diagnostics are best-effort */ }
    }
  },
  /**
   * One-time migration helper for existing plaintext values; safe/idempotent.
   * If a key is unavailable, leaves the legacy value untouched and reports needsKey.
   */
  async migrateStoredMetaAccessToken(id: number): Promise<{ migrated: boolean; needsKey: boolean; encrypted: boolean }> {
    const row = await sql.get<Pick<Row, 'meta_access_token'>>('SELECT meta_access_token FROM employee_whatsapp_numbers WHERE id=?', [id]);
    if (!row) return { migrated: false, needsKey: false, encrypted: false };
    const result = migrateSecretForStorage(row.meta_access_token);
    if (result.migrated) {
      await sql.run(`UPDATE employee_whatsapp_numbers SET meta_access_token=?, updated_at=${sql.nowExpr} WHERE id=?`, [result.value, id]);
    }
    return { migrated: result.migrated, needsKey: result.needsKey, encrypted: Boolean(result.value && String(result.value).startsWith('enc:v1:')) };
  },
  async migrateAllStoredMetaAccessTokens(): Promise<{ total: number; migrated: number; needsKey: number }> {
    const rows = await sql.all<Pick<Row, 'id' | 'meta_access_token'>>("SELECT id, meta_access_token FROM employee_whatsapp_numbers WHERE meta_access_token IS NOT NULL AND meta_access_token != '' AND meta_access_token NOT LIKE 'enc:v1:%'");
    let migrated = 0;
    let needsKey = 0;
    for (const row of rows) {
      const result = await this.migrateStoredMetaAccessToken(Number(row.id));
      if (result.migrated) migrated++;
      if (result.needsKey) needsKey++;
    }
    return { total: rows.length, migrated, needsKey };
  },
  async remove(id: number) {
    await sql.run('DELETE FROM employee_whatsapp_numbers WHERE id=?', [id]);
  },
};
