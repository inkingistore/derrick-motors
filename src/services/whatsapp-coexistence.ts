/**
 * Phase 1 foundations for WhatsApp Business App + Cloud API Coexistence.
 *
 * This module is deliberately side-effect free: it reads no database, calls no
 * Meta API, and never logs payloads. It provides the version-specific Embedded
 * Signup parsing, the explicit onboarding state vocabulary, and safe
 * classification of coexistence webhook payloads. Server-side onboarding and
 * processor code must still validate Meta evidence before changing state.
 */

export const COEXISTENCE_ONBOARDING_STATES = [
  'standalone_cloud_api',
  'business_app_active',
  'coexistence_onboarding_pending',
  'coexistence_active',
  'migration_registration_required',
  'disconnected',
  'error_needs_owner_action',
] as const;

export type WhatsAppOnboardingState = (typeof COEXISTENCE_ONBOARDING_STATES)[number];

export type EmbeddedSignupVersion = 'v4' | 'v5';

/** Safe, non-secret sync outcome persisted for owner review. */
export const COEXISTENCE_SYNC_STATUSES = [
  'not_requested',
  'in_progress',
  'complete',
  'declined',
  'needs_owner_action',
] as const;
export type CoexistenceSyncStatus = (typeof COEXISTENCE_SYNC_STATUSES)[number];

const META_ID = /^\d{5,30}$/;

const ALLOWED_TRANSITIONS: Record<WhatsAppOnboardingState, ReadonlyArray<WhatsAppOnboardingState>> = {
  standalone_cloud_api: ['business_app_active', 'coexistence_onboarding_pending', 'migration_registration_required', 'error_needs_owner_action'],
  business_app_active: ['coexistence_onboarding_pending', 'migration_registration_required', 'error_needs_owner_action', 'disconnected'],
  coexistence_onboarding_pending: ['coexistence_active', 'migration_registration_required', 'error_needs_owner_action', 'disconnected'],
  coexistence_active: ['migration_registration_required', 'error_needs_owner_action', 'disconnected'],
  migration_registration_required: ['coexistence_onboarding_pending', 'standalone_cloud_api', 'error_needs_owner_action', 'disconnected'],
  disconnected: ['business_app_active', 'coexistence_onboarding_pending', 'migration_registration_required', 'error_needs_owner_action'],
  error_needs_owner_action: ['business_app_active', 'coexistence_onboarding_pending', 'migration_registration_required', 'standalone_cloud_api', 'disconnected'],
};

/** Confirmed/pending coexistence states block manual Cloud API PIN registration. */
export function isCoexistenceOnboardingState(state: WhatsAppOnboardingState | string | null | undefined): boolean {
  return state === 'business_app_active'
    || state === 'coexistence_onboarding_pending'
    || state === 'coexistence_active';
}

export function canTransitionOnboardingState(
  from: WhatsAppOnboardingState,
  to: WhatsAppOnboardingState,
): boolean {
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertOnboardingTransition(
  from: WhatsAppOnboardingState,
  to: WhatsAppOnboardingState,
): void {
  if (!canTransitionOnboardingState(from, to)) {
    throw new Error(`Invalid WhatsApp onboarding state transition: ${from} -> ${to}`);
  }
}

/** Default off. Only explicit opt-in values enable the feature. */
export function coexistenceEnabled(): boolean {
  const raw = (process.env.WA_COEXISTENCE_ENABLED || '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
}

/**
 * v4 is the safe default until the owner establishes that the configured Meta
 * Login for Business configuration supports v5. v5 is parsed/tested but must be
 * explicitly selected with WA_EMBEDDED_SIGNUP_VERSION=v5.
 */
export function embeddedSignupVersionSetting(): { version: EmbeddedSignupVersion; invalidValue: boolean } {
  const raw = (process.env.WA_EMBEDDED_SIGNUP_VERSION || '').trim().toLowerCase();
  if (raw === 'v5') return { version: 'v5', invalidValue: false };
  return { version: 'v4', invalidValue: Boolean(raw && raw !== 'v4') };
}

export function embeddedSignupVersion(): EmbeddedSignupVersion {
  return embeddedSignupVersionSetting().version;
}

export function buildEmbeddedSignupExtras(
  version: EmbeddedSignupVersion,
  coexistenceOn: boolean,
): Record<string, unknown> {
  if (version === 'v5') {
    // v5 has Business App onboarding on by default; opt out when disabled.
    return coexistenceOn
      ? { version: 'v5' }
      : { version: 'v5', features: [{ name: 'whatsapp_business_app_onboarding', enabled: false }] };
  }
  // v4 opts in with featureType and ignores sessionInfoVersion.
  return coexistenceOn
    ? { version: 'v4', featureType: 'whatsapp_business_app_onboarding' }
    : { version: 'v4' };
}

export interface ParsedEmbeddedSignupSession {
  version: EmbeddedSignupVersion;
  event: 'FINISH' | 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING';
  phoneNumberId: string;
  messagingAccountId: string;
  /** Hint only. Server must confirm with Meta before changing onboarding state. */
  isOnBusinessApp: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function requiredId(value: unknown, field: string): string {
  const id = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  if (!META_ID.test(id)) throw new Error(`Invalid Embedded Signup ${field}`);
  return id;
}

/** Parse an untrusted postMessage payload with version-specific rules. */
export function parseEmbeddedSignupSessionEvent(
  version: EmbeddedSignupVersion,
  value: unknown,
): ParsedEmbeddedSignupSession {
  const root = asRecord(value);
  if (!root || String(root.type || '') !== 'WA_EMBEDDED_SIGNUP') {
    throw new Error('Invalid Embedded Signup session payload');
  }
  const event = String(root.event || '').toUpperCase();
  if (event !== 'FINISH' && event !== 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
    throw new Error('Invalid Embedded Signup completion event');
  }
  const data = asRecord(root.data);
  if (!data) throw new Error('Invalid Embedded Signup session payload');
  const phoneNumberId = requiredId(data.phone_number_id ?? data.phoneNumberId, 'phone number ID');

  if (version === 'v5') {
    const ids = Array.isArray(data.messaging_account_ids) ? data.messaging_account_ids : [];
    const messagingAccountId = requiredId(ids[0], 'messaging account ID');
    return {
      version,
      event,
      phoneNumberId,
      messagingAccountId,
      isOnBusinessApp: data.is_on_biz_app === true,
    };
  }

  const wabaId = requiredId(data.waba_id ?? data.wabaId ?? data.messaging_account_ids, 'WABA ID');
  return {
    version,
    event,
    phoneNumberId,
    messagingAccountId: wabaId,
    isOnBusinessApp: event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
  };
}

export type CoexistenceMessageProvenance = 'whatsapp_business_app' | 'history';
export type CoexistenceWebhookKind = 'history' | 'smb_message_echoes' | 'smb_app_state_sync' | 'account_update';

export interface CoexistenceMessageRef {
  wamid: string;
  timestamp: string | null;
  type: string;
  direction: 'inbound' | 'outbound';
  customerPhone: string | null;
  userId: string | null;
  parentUserId: string | null;
  provenance: CoexistenceMessageProvenance;
  /** Kept internal for safe description by the processor; never logged directly. */
  raw: unknown;
}

export interface CoexistenceContactRef {
  userId: string;
  parentUserId: string | null;
  waId: string | null;
  action: 'add' | 'remove' | 'unknown';
}

export interface CoexistenceLifecycleRef {
  event: 'PARTNER_ADDED' | 'PARTNER_REMOVED' | 'ACCOUNT_OFFBOARDED' | 'ACCOUNT_RECONNECTED';
  wabaId: string | null;
  phoneNumberId: string | null;
  reason: string | null;
  initiatedBy: string | null;
}

export interface CoexistenceWebhookEvent {
  kind: CoexistenceWebhookKind;
  phoneNumberId: string | null;
  wabaId: string | null;
  messages: CoexistenceMessageRef[];
  contacts: CoexistenceContactRef[];
  lifecycle: CoexistenceLifecycleRef | null;
  syncProgress: number | null;
  syncErrorCode: number | null;
  phase: number | null;
  chunkOrder: number | null;
}

/** Fixed, non-secret issue codes; Meta payload text is never copied into these. */
export type CoexistenceWebhookIssueCode =
  | 'HISTORY_SYNC_COMPLETE'
  | 'HISTORY_SHARING_DECLINED'
  | 'HISTORY_SYNC_ERROR'
  | 'MALFORMED_HISTORY_PAYLOAD'
  | 'MALFORMED_CONTACT_SYNC_PAYLOAD'
  | 'MALFORMED_MESSAGE_ECHO_PAYLOAD';

export interface CoexistenceWebhookIssue {
  phoneNumberId: string | null;
  code: CoexistenceWebhookIssueCode;
  /** Only a numeric Meta error code, never a title/message/body. */
  errorCode: number | null;
  syncStatus: CoexistenceSyncStatus;
  /** Malformed Meta shapes must not be acknowledged as a clean completion. */
  ambiguous: boolean;
}

function str(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim();
}

function digitsOnly(value: string): string {
  return value.replace(/[^\d]/g, '');
}

function samePhone(left: string, right: string): boolean {
  if (!left || !right) return false;
  return digitsOnly(left) === digitsOnly(right);
}

/** Opaque Business App sender IDs (BSUID etc.) must never be stored as phone numbers. */
function looksLikePhone(value: string): boolean {
  return /^\+?\d{6,20}$/.test(value);
}

function idOrNull(value: unknown): string | null {
  const id = str(value);
  return META_ID.test(id) ? id : null;
}

function timestampOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  return raw || null;
}

function numberOrNull(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function pushMessage(
  out: CoexistenceMessageRef[],
  raw: unknown,
  provenance: CoexistenceMessageProvenance,
  direction: 'inbound' | 'outbound',
  customerPhone: string | null,
  userId: string | null,
  parentUserId: string | null,
): void {
  const record = asRecord(raw);
  if (!record) return;
  const wamid = str(record.id);
  if (!wamid) return;
  out.push({
    wamid,
    timestamp: timestampOrNull(record.timestamp),
    type: str(record.type).toLowerCase() || 'text',
    direction,
    customerPhone: customerPhone ? str(customerPhone) : null,
    userId: userId ? str(userId) : null,
    parentUserId: parentUserId ? str(parentUserId) : null,
    provenance,
    raw: record,
  });
}

const LIFECYCLE_EVENTS = new Set(['PARTNER_ADDED', 'PARTNER_REMOVED', 'ACCOUNT_OFFBOARDED', 'ACCOUNT_RECONNECTED']);

/** Classify supported coexistence webhook fields without processing message content. */
export function classifyCoexistenceWebhook(payload: unknown): CoexistenceWebhookEvent[] {
  const root = asRecord(payload);
  if (!root) return [];
  const entries = Array.isArray(root.entry) ? root.entry : [];
  const out: CoexistenceWebhookEvent[] = [];

  for (const entryValue of entries) {
    const entry = asRecord(entryValue);
    if (!entry) continue;
    const entryWabaId = idOrNull(entry.id);
    const changes = Array.isArray(entry.changes) ? entry.changes : [];

    for (const changeValue of changes) {
      const change = asRecord(changeValue);
      if (!change) continue;
      const value = asRecord(change.value);
      if (!value) continue;
      const field = str(change.field);
      const metadata = asRecord(value.metadata);
      const phoneNumberId = idOrNull(metadata?.phone_number_id);
      const displayPhone = str(metadata?.display_phone_number);
      const wabaId = idOrNull(value.waba_info && (value.waba_info as Record<string, unknown>).waba_id) || entryWabaId;

      if (field === 'account_update') {
        const eventName = str(value.event).toUpperCase();
        if (!LIFECYCLE_EVENTS.has(eventName)) continue;
        const disconnection = asRecord(value.disconnection_info);
        out.push({
          kind: 'account_update',
          phoneNumberId: idOrNull(value.phone_number_id) || phoneNumberId,
          wabaId,
          messages: [],
          contacts: [],
          lifecycle: {
            event: eventName as CoexistenceLifecycleRef['event'],
            wabaId,
            phoneNumberId: idOrNull(value.phone_number_id) || phoneNumberId,
            reason: disconnection ? str(disconnection.reason) || null : null,
            initiatedBy: disconnection ? str(disconnection.initiated_by) || null : null,
          },
          syncProgress: null,
          syncErrorCode: null,
          phase: null,
          chunkOrder: null,
        });
        continue;
      }

      if (field === 'smb_message_echoes') {
        const contacts = Array.isArray(value.contacts) ? value.contacts : [];
        const echoes = Array.isArray(value.message_echoes) ? value.message_echoes : [];
        const messages: CoexistenceMessageRef[] = [];
        for (const echo of echoes) {
          const echoRecord = asRecord(echo);
          if (!echoRecord) continue;
          const to = str(echoRecord.to);
          const userId = str(echoRecord.to_user_id);
          const contact = contacts.find((candidate) => {
            const record = asRecord(candidate);
            return record && str(record.user_id) === userId;
          });
          const contactRecord = asRecord(contact);
          const customerPhone = to || str(contactRecord?.wa_id) || null;
          pushMessage(messages, echo, 'whatsapp_business_app', 'outbound', customerPhone, userId, str(echoRecord.to_parent_user_id) || null);
        }
        out.push({ kind: 'smb_message_echoes', phoneNumberId, wabaId, messages, contacts: [], lifecycle: null, syncProgress: null, syncErrorCode: null, phase: null, chunkOrder: null });
        continue;
      }

      if (field === 'history') {
        const histories = Array.isArray(value.history) ? value.history : [];
        const messages: CoexistenceMessageRef[] = [];
        let syncProgress: number | null = null;
        let syncErrorCode: number | null = null;
        let phase: number | null = null;
        let chunkOrder: number | null = null;
        for (const historyItem of histories) {
          const history = asRecord(historyItem);
          if (!history) continue;
          const meta = asRecord(history.metadata);
          syncProgress = numberOrNull(meta?.progress) ?? syncProgress;
          phase = numberOrNull(meta?.phase) ?? phase;
          chunkOrder = numberOrNull(meta?.chunk_order) ?? chunkOrder;
          // `history[].errors[]` (for example code 2593109) is a valid sync
          // outcome. Capture only the numeric code; never keep Meta's human text.
          const historyErrors = Array.isArray(history.errors) ? history.errors : [];
          for (const errorValue of historyErrors) {
            const errorRecord = asRecord(errorValue);
            const code = errorRecord ? numberOrNull(errorRecord.code ?? errorRecord.error_code) : null;
            if (code !== null) syncErrorCode = code;
          }
          const threads = Array.isArray(history.threads) ? history.threads : [];
          for (const threadValue of threads) {
            const thread = asRecord(threadValue);
            if (!thread) continue;
            const context = asRecord(thread.context);
            const threadId = str(thread.id);
            const threadWaId = str(context?.wa_id);
            const threadPhone = looksLikePhone(threadId) ? threadId : (looksLikePhone(threadWaId) ? threadWaId : null);
            const threadUserId = !looksLikePhone(threadId) ? threadId : (str(context?.user_id) || null);
            const contextUserId = str(context?.user_id) || threadUserId || null;
            const contextParentUserId = str(context?.parent_user_id) || null;
            const historyMessages = Array.isArray(thread.messages) ? thread.messages : [];
            for (const message of historyMessages) {
              const record = asRecord(message);
              if (!record) continue;
              const from = str(record.from);
              const provenance: CoexistenceMessageProvenance = 'history';
              const businessSent = Boolean(displayPhone && samePhone(from, displayPhone));
              const direction: 'inbound' | 'outbound' = businessSent ? 'outbound' : 'inbound';
              const customerPhone = direction === 'outbound'
                ? threadPhone
                : (looksLikePhone(from) ? from : (threadPhone || null));
              const userId = str(record.from_user_id) || (!looksLikePhone(from) ? from : null) || contextUserId || null;
              const parentUserId = str(record.from_parent_user_id) || contextParentUserId || null;
              const error = numberOrNull((asRecord(record.error) || {}).code ?? record.error_code);
              if (error !== null) syncErrorCode = error;
              pushMessage(messages, message, provenance, direction, customerPhone, userId, parentUserId);
            }
          }
        }
        out.push({ kind: 'history', phoneNumberId, wabaId, messages, contacts: [], lifecycle: null, syncProgress, syncErrorCode, phase, chunkOrder });
        continue;
      }

      if (field === 'smb_app_state_sync') {
        const stateSync = Array.isArray(value.state_sync) ? value.state_sync : [];
        const contacts: CoexistenceContactRef[] = [];
        for (const contactValue of stateSync) {
          const item = asRecord(contactValue);
          if (!item || str(item.type) !== 'contact') continue;
          const contact = asRecord(item.contact);
          if (!contact) continue;
          const userId = str(contact.user_id);
          if (!userId) continue;
          const action = str(item.action).toLowerCase();
          contacts.push({
            userId,
            parentUserId: str(contact.parent_user_id) || null,
            waId: str(contact.phone_number) || null,
            action: action === 'add' || action === 'remove' ? action : 'unknown',
          });
        }
        out.push({ kind: 'smb_app_state_sync', phoneNumberId, wabaId, messages: [], contacts, lifecycle: null, syncProgress: null, syncErrorCode: null, phase: null, chunkOrder: null });
      }
    }
  }

  return out;
}

const COEXISTENCE_WEBHOOK_FIELDS = new Set(['history', 'smb_app_state_sync', 'smb_message_echoes']);

/**
 * Detect recognized-but-unusable coexistence deliveries and valid sync
 * outcomes that the owner must see. Only fixed codes and numeric error codes
 * leave this function; no Meta message text or payload is retained.
 */
export function detectCoexistenceWebhookIssues(payload: unknown): CoexistenceWebhookIssue[] {
  const root = asRecord(payload);
  if (!root) return [];
  const issues: CoexistenceWebhookIssue[] = [];

  for (const entryValue of Array.isArray(root.entry) ? root.entry : []) {
    const entry = asRecord(entryValue);
    if (!entry) continue;
    for (const changeValue of Array.isArray(entry.changes) ? entry.changes : []) {
      const change = asRecord(changeValue);
      if (!change) continue;
      const field = str(change.field);
      if (!COEXISTENCE_WEBHOOK_FIELDS.has(field)) continue;
      const value = asRecord(change.value);
      const phoneNumberId = idOrNull(asRecord(value?.metadata)?.phone_number_id);

      const push = (
        code: CoexistenceWebhookIssueCode,
        errorCode: number | null,
        syncStatus: CoexistenceSyncStatus,
        ambiguous: boolean,
      ) => issues.push({ phoneNumberId, code, errorCode, syncStatus, ambiguous });

      const malformedCode: CoexistenceWebhookIssueCode = field === 'history'
        ? 'MALFORMED_HISTORY_PAYLOAD'
        : field === 'smb_app_state_sync'
          ? 'MALFORMED_CONTACT_SYNC_PAYLOAD'
          : 'MALFORMED_MESSAGE_ECHO_PAYLOAD';
      if (!value) {
        push(malformedCode, null, 'needs_owner_action', true);
        continue;
      }

      if (field === 'history') {
        const histories = Array.isArray(value.history) ? value.history : null;
        if (!histories) {
          push(malformedCode, null, 'needs_owner_action', true);
          continue;
        }
        let syncComplete = false;
        for (const historyValue of histories) {
          const history = asRecord(historyValue);
          if (!history) {
            push(malformedCode, null, 'needs_owner_action', true);
            continue;
          }
          const errors = Array.isArray(history.errors) ? history.errors : [];
          for (const errorValue of errors) {
            const errorRecord = asRecord(errorValue);
            const errorCode = errorRecord ? numberOrNull(errorRecord.code ?? errorRecord.error_code) : null;
            if (errorCode === null) continue;
            if (errorCode === 2593109) {
              push('HISTORY_SHARING_DECLINED', errorCode, 'declined', false);
            } else {
              push('HISTORY_SYNC_ERROR', errorCode, 'needs_owner_action', false);
            }
          }
          if (numberOrNull(asRecord(history.metadata)?.progress) === 100) syncComplete = true;
        }
        if (syncComplete) push('HISTORY_SYNC_COMPLETE', null, 'complete', false);
        continue;
      }

      if (field === 'smb_app_state_sync') {
        if (!Array.isArray(value.state_sync)) push(malformedCode, null, 'needs_owner_action', true);
        continue;
      }

      if (!Array.isArray(value.message_echoes)) push(malformedCode, null, 'needs_owner_action', true);
    }
  }

  return issues;
}

/** Dedupe message references within one webhook payload before persistence. */
export function uniqueCoexistenceMessages(events: CoexistenceWebhookEvent[]): CoexistenceMessageRef[] {
  const seen = new Set<string>();
  const out: CoexistenceMessageRef[] = [];
  for (const event of events) {
    for (const message of event.messages) {
      const key = `${event.phoneNumberId || ''}|${message.wamid}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(message);
    }
  }
  return out;
}
