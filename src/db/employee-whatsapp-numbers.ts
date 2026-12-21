import { sql } from './connection';
import { decryptSecret, encryptSecretForStorage, migrateSecretForStorage } from '../lib/secret-crypto';
import {
  assertOnboardingTransition,
  COEXISTENCE_ONBOARDING_STATES,
  COEXISTENCE_SYNC_STATUSES,
  type CoexistenceSyncStatus,
  type WhatsAppOnboardingState,
} from '../services/whatsapp-coexistence';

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
  /** Explicit lifecycle state. Never inferred from a phone number, token, or user input. */
  onboardingState: WhatsAppOnboardingState;
  coexistenceLinkStatus: 'not_applicable' | 'pending' | 'active' | 'business_app_only' | 'registration_required' | 'needs_owner_action' | 'disconnected';
  coexistenceMetaIsOnBusinessApp: boolean | null;
  coexistencePlatformType: string | null;
  coexistenceConfirmedAt: string | null;
  coexistenceLastLifecycleEvent: string | null;
  coexistenceLastLifecycleAt: string | null;
  /** Safe sync outcome for owner review; no payload text or secret is stored here. */
  coexistenceSyncStatus: CoexistenceSyncStatus;
  /** Numeric Meta error code only, stored as text. */
  coexistenceSyncErrorCode: string | null;
  coexistenceSyncDetail: string | null;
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

/**
 * A number can only send through the WhatsApp Cloud API when the three legacy
 * flags are true AND its explicit onboarding state permits Cloud API sending.
 * Coexistence states that are pending, detected-only, disconnected, or in an
 * error/recovery path never become ready from legacy flags alone.
 */
export function isNumberReadyForCloudApi(number: EmployeeWhatsAppNumber): boolean {
  const baseReady = number.connectionStatus === 'connected' && number.verificationStatus === 'verified' && number.cloudApiRegistered;
  if (!baseReady) return false;
  switch (number.onboardingState) {
    case 'standalone_cloud_api':
      return true;
    case 'coexistence_active':
      return number.coexistenceLinkStatus === 'active';
    default:
      return false;
  }
}

/** Structured missing steps for the Settings/Inbox UI. Never includes secrets. */
export function whatsappNumberMissingSteps(number: EmployeeWhatsAppNumber): string[] {
  const missing: string[] = [];
  if (number.verificationStatus !== 'verified') missing.push('Meta verification');
  if (!number.cloudApiRegistered) missing.push('Cloud API registration');
  if (number.connectionStatus !== 'connected') missing.push('CRM connection');
  if (number.coexistenceLinkStatus === 'pending') missing.push('Coexistence onboarding confirmation');
  if (number.coexistenceLinkStatus === 'needs_owner_action') missing.push('Owner review of coexistence state');
  if (number.coexistenceLinkStatus === 'disconnected') missing.push('Meta Business App reconnection');
  if (number.coexistenceSyncStatus === 'needs_owner_action') missing.push('Owner review of coexistence sync failure');
  if (number.coexistenceSyncStatus === 'declined') missing.push('History sharing declined; no past chats imported');
  return missing;
}

type Row = {
  id: number; employee_id: number | null; phone_number_id: string; waba_id: string | null; display_number: string;
  connection_status: string; verification_status: string; cloud_api_registered: number | null; meta_access_token: string | null;
  onboarding_state?: string | null; coexistence_link_status?: string | null;
  coexistence_meta_is_on_business_app?: number | null; coexistence_platform_type?: string | null;
  coexistence_confirmed_at?: string | null; coexistence_last_lifecycle_event?: string | null; coexistence_last_lifecycle_at?: string | null;
  coexistence_sync_status?: string | null; coexistence_sync_error_code?: string | null; coexistence_sync_detail?: string | null;
  connected_at: string | null; disconnected_at: string | null;
  created_at: string; updated_at: string;
};

function shape(r: Row): EmployeeWhatsAppNumber {
  const onboardingState = (r.onboarding_state || 'standalone_cloud_api') as WhatsAppOnboardingState;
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
    onboardingState,
    coexistenceLinkStatus: (r.coexistence_link_status || 'not_applicable') as EmployeeWhatsAppNumber['coexistenceLinkStatus'],
    coexistenceMetaIsOnBusinessApp: r.coexistence_meta_is_on_business_app === null || r.coexistence_meta_is_on_business_app === undefined
      ? null
      : r.coexistence_meta_is_on_business_app === 1,
    coexistencePlatformType: r.coexistence_platform_type ?? null,
    coexistenceConfirmedAt: r.coexistence_confirmed_at ?? null,
    coexistenceLastLifecycleEvent: r.coexistence_last_lifecycle_event ?? null,
    coexistenceLastLifecycleAt: r.coexistence_last_lifecycle_at ?? null,
    coexistenceSyncStatus: (r.coexistence_sync_status || 'not_requested') as CoexistenceSyncStatus,
    coexistenceSyncErrorCode: r.coexistence_sync_error_code ?? null,
    coexistenceSyncDetail: r.coexistence_sync_detail ?? null,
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

  /**
   * All coexistence transitions go through one guarded path. Callers must have
   * already validated Meta evidence; no phone number, token, or client-supplied
   * hint is ever used to choose a state.
   */
  async setOnboardingState(
    id: number,
    to: WhatsAppOnboardingState,
    patch: {
      coexistenceLinkStatus?: EmployeeWhatsAppNumber['coexistenceLinkStatus'];
      coexistenceMetaIsOnBusinessApp?: boolean | null;
      coexistencePlatformType?: string | null;
      coexistenceConfirmedAt?: string | null;
      coexistenceLastLifecycleEvent?: string | null;
      coexistenceLastLifecycleAt?: string | null;
      coexistenceSyncStatus?: CoexistenceSyncStatus;
      coexistenceSyncErrorCode?: string | null;
      coexistenceSyncDetail?: string | null;
      connectionStatus?: EmployeeWhatsAppNumber['connectionStatus'];
      verificationStatus?: EmployeeWhatsAppNumber['verificationStatus'];
      cloudApiRegistered?: boolean;
      clearConnectedAt?: boolean;
      setDisconnectedAt?: boolean;
    } = {},
  ) {
    const current = await this.get(id);
    if (!current) throw new Error('WHATSAPP_NUMBER_NOT_FOUND');
    if (!COEXISTENCE_ONBOARDING_STATES.includes(current.onboardingState)) {
      throw new Error('Invalid current WhatsApp onboarding state');
    }
    assertOnboardingTransition(current.onboardingState, to);

    const sets = ['onboarding_state=?', `updated_at=${sql.nowExpr}`];
    const params: Array<string | number | null> = [to];
    const column = (value: unknown) => value === undefined ? null : (typeof value === 'boolean' ? (value ? 1 : 0) : value);
    const additions: Array<[string, unknown]> = [
      ['coexistence_link_status', patch.coexistenceLinkStatus],
      ['coexistence_meta_is_on_business_app', patch.coexistenceMetaIsOnBusinessApp],
      ['coexistence_platform_type', patch.coexistencePlatformType],
      ['coexistence_confirmed_at', patch.coexistenceConfirmedAt],
      ['coexistence_last_lifecycle_event', patch.coexistenceLastLifecycleEvent],
      ['coexistence_last_lifecycle_at', patch.coexistenceLastLifecycleAt],
      ['coexistence_sync_status', patch.coexistenceSyncStatus],
      ['coexistence_sync_error_code', patch.coexistenceSyncErrorCode],
      ['coexistence_sync_detail', patch.coexistenceSyncDetail],
      ['connection_status', patch.connectionStatus],
      ['verification_status', patch.verificationStatus],
      ['cloud_api_registered', patch.cloudApiRegistered],
    ];
    for (const [name, value] of additions) {
      if (value === undefined) continue;
      // Timestamp helpers are SQL expressions, never literal text values.
      if (value === sql.nowExpr) sets.push(`${name}=${sql.nowExpr}`);
      else {
        sets.push(`${name}=?`);
        params.push(column(value) as string | number | null);
      }
    }
    if (patch.clearConnectedAt) sets.push('connected_at=NULL');
    if (patch.setDisconnectedAt) sets.push(`disconnected_at=${sql.nowExpr}`);
    // Conditional on the observed state: a concurrent transition cannot be
    // overwritten by this caller's stale read.
    const result = await sql.run(
      `UPDATE employee_whatsapp_numbers SET ${sets.join(', ')} WHERE id=? AND onboarding_state=?`,
      [...params, id, current.onboardingState],
    );
    if (result.changes !== 1) throw new Error('WHATSAPP_ONBOARDING_STATE_CONFLICT');
    return this.get(id);
  },
  async markBusinessAppActive(
    id: number,
    evidence: { isOnBusinessApp: boolean; platformType?: string | null } = { isOnBusinessApp: true },
  ) {
    return this.setOnboardingState(id, 'business_app_active', {
      coexistenceLinkStatus: 'business_app_only',
      coexistenceMetaIsOnBusinessApp: evidence.isOnBusinessApp,
      coexistencePlatformType: evidence.platformType ?? null,
      coexistenceConfirmedAt: sql.nowExpr,
      coexistenceLastLifecycleEvent: 'BUSINESS_APP_ACTIVE_DETECTED',
      coexistenceLastLifecycleAt: sql.nowExpr,
      connectionStatus: 'pending',
      verificationStatus: 'verified',
      cloudApiRegistered: false,
      clearConnectedAt: true,
    });
  },
  async markCoexistencePending(
    id: number,
    evidence: { isOnBusinessApp: boolean; platformType?: string | null } = { isOnBusinessApp: true },
  ) {
    return this.setOnboardingState(id, 'coexistence_onboarding_pending', {
      coexistenceLinkStatus: 'pending',
      coexistenceMetaIsOnBusinessApp: evidence.isOnBusinessApp,
      coexistencePlatformType: evidence.platformType ?? null,
      coexistenceConfirmedAt: sql.nowExpr,
      coexistenceLastLifecycleEvent: 'COEXISTENCE_ONBOARDING_PENDING',
      coexistenceLastLifecycleAt: sql.nowExpr,
      connectionStatus: 'pending',
      verificationStatus: 'verified',
      cloudApiRegistered: false,
      clearConnectedAt: true,
    });
  },
  async markCoexistenceActive(
    id: number,
    evidence: { isOnBusinessApp: boolean; platformType?: string | null } = { isOnBusinessApp: true },
  ) {
    return this.setOnboardingState(id, 'coexistence_active', {
      coexistenceLinkStatus: 'active',
      coexistenceMetaIsOnBusinessApp: evidence.isOnBusinessApp,
      coexistencePlatformType: evidence.platformType ?? null,
      coexistenceConfirmedAt: sql.nowExpr,
      coexistenceLastLifecycleEvent: 'COEXISTENCE_ACTIVE',
      coexistenceLastLifecycleAt: sql.nowExpr,
      connectionStatus: 'connected',
      verificationStatus: 'verified',
      cloudApiRegistered: true,
    });
  },
  async markMigrationRequired(id: number, event = 'MIGRATION_REGISTRATION_REQUIRED') {
    return this.setOnboardingState(id, 'migration_registration_required', {
      coexistenceLinkStatus: 'registration_required',
      coexistenceLastLifecycleEvent: event,
      coexistenceLastLifecycleAt: sql.nowExpr,
      connectionStatus: 'pending',
      cloudApiRegistered: false,
      clearConnectedAt: true,
    });
  },
  async markNeedsOwnerAction(id: number, event = 'NEEDS_OWNER_ACTION') {
    return this.setOnboardingState(id, 'error_needs_owner_action', {
      coexistenceLinkStatus: 'needs_owner_action',
      coexistenceLastLifecycleEvent: event,
      coexistenceLastLifecycleAt: sql.nowExpr,
      connectionStatus: 'pending',
      cloudApiRegistered: false,
      clearConnectedAt: true,
    });
  },
  async markCoexistenceDisconnected(id: number, event = 'ACCOUNT_OFFBOARDED') {
    return this.setOnboardingState(id, 'disconnected', {
      coexistenceLinkStatus: 'disconnected',
      coexistenceLastLifecycleEvent: event,
      coexistenceLastLifecycleAt: sql.nowExpr,
      connectionStatus: 'disconnected',
      cloudApiRegistered: false,
      clearConnectedAt: true,
      setDisconnectedAt: true,
    });
  },
  async markStandaloneCloudApi(id: number) {
    return this.setOnboardingState(id, 'standalone_cloud_api', {
      coexistenceLinkStatus: 'not_applicable',
      coexistenceLastLifecycleEvent: 'STANDALONE_CLOUD_API',
      coexistenceLastLifecycleAt: sql.nowExpr,
    });
  },

  /**
   * Persist only safe, fixed sync outcomes for owner review. Standalone rows
   * are never changed by coexistence webhooks.
   */
  async setCoexistenceSyncStatus(
    id: number,
    status: CoexistenceSyncStatus,
    detail: string | null = null,
    errorCode: number | string | null = null,
  ) {
    if (!COEXISTENCE_SYNC_STATUSES.includes(status)) throw new Error('Invalid coexistence sync status');
    const safeDetail = detail ? String(detail).slice(0, 120) : null;
    const safeCode = errorCode === null || errorCode === '' ? null : String(errorCode).slice(0, 32);
    await sql.run(
      `UPDATE employee_whatsapp_numbers
       SET coexistence_sync_status=?,
           coexistence_sync_error_code=?,
           coexistence_sync_detail=?,
           coexistence_last_lifecycle_event=COALESCE(?, coexistence_last_lifecycle_event),
           coexistence_last_lifecycle_at=${sql.nowExpr},
           updated_at=${sql.nowExpr}
       WHERE id=? AND onboarding_state<>'standalone_cloud_api'`,
      [status, safeCode, safeDetail, safeDetail, id],
    );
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
