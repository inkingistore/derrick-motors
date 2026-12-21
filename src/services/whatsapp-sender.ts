/**
 * Phase 2 sender resolution.
 *
 * A conversation's `phone_number_id` is the exact number that received the
 * customer's message. It is preserved verbatim: this module never falls back to
 * an unrelated ready number and never rewrites the conversation. The only
 * compatibility path is D8's controlled, audited use of the legacy global
 * `WA_ACCESS_TOKEN` when the resolved number has no stored token.
 */
import {
  employeeWhatsAppNumbers,
  isNumberReadyForCloudApi,
  numberRegistrationState,
  whatsappNumberMissingSteps,
  type EmployeeWhatsAppNumber,
} from '../db/employee-whatsapp-numbers';
import { activity } from '../db/activity';
import { compatibilityAccessToken, globalAccessTokenConfigured, redactWhatsappSecrets } from './whatsapp';

export type WhatsAppTokenSource = 'number' | 'global-fallback';

export type WhatsAppSenderResolution =
  | {
      ok: true;
      number: EmployeeWhatsAppNumber;
      /** Backend-only secret; never returned by an API or written to a log. */
      token: string;
      tokenSource: WhatsAppTokenSource;
    }
  | { ok: false; status: 400 | 409; code: string; error: string; details?: Record<string, unknown> };

/** D8: migration compatibility is opt-out, but every use is auditable. */
export function globalTokenFallbackEnabled(): boolean {
  const flag = (process.env.WA_ALLOW_GLOBAL_TOKEN_FALLBACK || '').trim().toLowerCase();
  return flag !== '0' && flag !== 'false' && flag !== 'off' && flag !== 'no';
}

function auditGlobalFallback(number: EmployeeWhatsAppNumber): void {
  const detail = {
    phoneNumberId: number.phoneNumberId,
    employeeId: number.employeeId,
    tokenSource: 'global-fallback' as const,
    note: 'Legacy WA_ACCESS_TOKEN used because this number has no stored token',
  };
  // No token value is ever included in the audit record or console output.
  void activity
    .log({
      subjectType: 'whatsapp_number',
      subjectId: number.id,
      actor: 'system',
      action: 'whatsapp_global_token_fallback',
      detail,
    })
    .catch((err: unknown) => {
      console.warn('[WhatsApp sender] could not persist global-token fallback audit:', redactWhatsappSecrets(err));
    });
  console.warn(
    '[WhatsApp sender] D8 global-token fallback used for number',
    redactWhatsappSecrets(number.phoneNumberId),
    '(no token value logged)',
  );
}

/**
 * Resolves the exact sender and a usable access token for a phone number id.
 * Returns a structured failure the route can map to 400/409 without guessing a
 * different number.
 */
export async function resolveWhatsAppSenderForPhoneNumberId(
  phoneNumberId: string | null | undefined,
): Promise<WhatsAppSenderResolution> {
  const exactId = typeof phoneNumberId === 'string' ? phoneNumberId.trim() : '';
  if (!exactId) {
    return {
      ok: false,
      status: 409,
      code: 'whatsapp_number_missing',
      error: 'This conversation has no receiving WhatsApp number. An owner must review it before sending.',
    };
  }

  const number = await employeeWhatsAppNumbers.getByPhoneNumberId(exactId);
  if (!number) {
    return {
      ok: false,
      status: 409,
      code: 'whatsapp_number_unregistered',
      error: 'The WhatsApp number that received this conversation is not registered. An owner must register it before sending; no other number will be substituted.',
    };
  }
  if (!isNumberReadyForCloudApi(number)) {
    return {
      ok: false,
      status: 409,
      code: 'whatsapp_number_not_ready',
      error: 'This WhatsApp number is not verified and connected for the Cloud API. An owner must complete its setup before sending.',
      details: {
        phoneNumberId: number.phoneNumberId,
        connectionStatus: number.connectionStatus,
        verificationStatus: number.verificationStatus,
        cloudApiRegistered: number.cloudApiRegistered,
        registrationState: numberRegistrationState(number),
        onboardingState: number.onboardingState,
        coexistenceLinkStatus: number.coexistenceLinkStatus,
        coexistenceSyncStatus: number.coexistenceSyncStatus,
        coexistenceSyncErrorCode: number.coexistenceSyncErrorCode,
        missingSteps: whatsappNumberMissingSteps(number),
      },
    };
  }

  const storedToken = await employeeWhatsAppNumbers.getDecryptedMetaAccessToken(number.id);
  if (storedToken) {
    return { ok: true, number, token: storedToken, tokenSource: 'number' };
  }

  if (globalAccessTokenConfigured() && globalTokenFallbackEnabled()) {
    // The global token is read inside the service module; we only need a value
    // for the outbound call. It is never exposed to the caller's response.
    const token = compatibilityAccessToken();
    if (token) {
      auditGlobalFallback(number);
      return { ok: true, number, token, tokenSource: 'global-fallback' };
    }
  }

  return {
    ok: false,
    status: 409,
    code: 'whatsapp_number_token_missing',
    error: 'This WhatsApp number has no access token. An owner must connect the number before sending; the global fallback is unavailable.',
    details: {
      phoneNumberId: number.phoneNumberId,
      connectionStatus: number.connectionStatus,
      verificationStatus: number.verificationStatus,
      cloudApiRegistered: number.cloudApiRegistered,
    },
  };
}

/** Convenience wrapper for the legacy replyFn signature used by the webhook. */
export async function resolveWhatsAppTokenForPhoneNumberId(
  phoneNumberId: string | null | undefined,
): Promise<{ token: string; source: WhatsAppTokenSource } | null> {
  const resolved = await resolveWhatsAppSenderForPhoneNumberId(phoneNumberId);
  return resolved.ok ? { token: resolved.token, source: resolved.tokenSource } : null;
}
