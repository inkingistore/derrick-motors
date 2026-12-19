/**
 * Safe WhatsApp diagnostics logging.
 *
 * Logs ONLY operational metadata: endpoint, method, status, duration, db duration,
 * and a coarse error category. NEVER logs tokens, PINs, message bodies, phone
 * numbers, customer names, or other personal data.
 */

export type WhatsAppErrorCategory =
  | 'timeout'
  | 'auth'
  | 'validation'
  | 'not_found'
  | 'conflict'
  | 'rate_limit'
  | 'upstream'
  | 'db'
  | 'aborted'
  | 'unknown';

const SECRET_PATTERNS = [
  /access_token[=:]\s*[^&\s]+/gi,
  /client_secret[=:]\s*[^&\s]+/gi,
  /appsecret_proof[=:]\s*[^&\s]+/gi,
  /authorization\s*:\s*bearer\s+[^\s"']+/gi,
  /EA[A-Za-z0-9]{10,}/g, // Meta-style token prefix
];

export function sanitizeDiagnosticText(value: unknown): string {
  let text = String(value ?? '');
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, '[redacted]');
  // Cap length to avoid accidental payload leakage.
  if (text.length > 240) text = text.slice(0, 240) + '...[truncated]';
  return text;
}

export function classifyWhatsAppError(err: unknown, statusCode?: number): WhatsAppErrorCategory {
  const status = statusCode ?? (typeof (err as any)?.status === 'number' ? (err as any).status : undefined);
  const code = String((err as any)?.code || '').toLowerCase();
  const message = String((err as any)?.message || '').toLowerCase();
  const name = String((err as any)?.name || '').toLowerCase();

  if (code === 'request_timeout' || code === 'etimedout' || code === 'aborted' || name === 'aborterror' || message.includes('timed out') || message.includes('timeout')) {
    return 'timeout';
  }
  if (status === 401 || status === 403 || code.includes('auth') || message.includes('unauthorized') || message.includes('forbidden')) return 'auth';
  if (status === 400 || status === 422 || code.includes('validation')) return 'validation';
  if (status === 404 || code.includes('not_found')) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 429) return 'rate_limit';
  if (status && status >= 502 && status <= 504) return 'upstream';
  if (code.startsWith('pg') || code === '23505' || code.includes('db_error') || message.includes('database') || message.includes('sql')) return 'db';
  if (message.includes('aborted') || message.includes('econnreset')) return 'aborted';
  if (status && status >= 500) return 'upstream';
  return 'unknown';
}

export interface WhatsAppDiagnosticEvent {
  endpoint: string;
  method: string;
  status: number;
  durationMs: number;
  dbMs?: number;
  errorCategory?: WhatsAppErrorCategory;
  ok: boolean;
}

export function logWhatsAppDiagnostic(event: WhatsAppDiagnosticEvent): void {
  // Structured single-line JSON for easy Vercel log filtering. No PII/secrets.
  const payload: Record<string, unknown> = {
    scope: 'whatsapp_api',
    endpoint: event.endpoint,
    method: event.method,
    status: event.status,
    durationMs: Math.round(event.durationMs),
    ok: event.ok,
  };
  if (typeof event.dbMs === 'number') payload.dbMs = Math.round(event.dbMs);
  if (event.errorCategory) payload.errorCategory = event.errorCategory;
  console.info('[WhatsAppAPI]', JSON.stringify(payload));
}

export type WhatsAppTokenSavePhase =
  | 'received'
  | 'authorized'
  | 'number_loaded'
  | 'encrypted'
  | 'updated'
  | 'responded'
  | 'aborted'
  | 'failed';

export interface WhatsAppTokenSaveDiagnosticEvent {
  phase: WhatsAppTokenSavePhase;
  durationMs: number;
  phaseDurationMs?: number;
  result?: 'ok' | 'error' | 'aborted';
  status?: number;
  errorCategory?: WhatsAppErrorCategory;
}

/**
 * Token-save lifecycle log. Carries only phase/timing/status/category so it can
 * never leak the access token, its encrypted form, request bodies or PII.
 */
export function logWhatsAppTokenSaveDiagnostic(event: WhatsAppTokenSaveDiagnosticEvent): void {
  const payload: Record<string, unknown> = {
    scope: 'whatsapp_token_save',
    phase: event.phase,
    durationMs: Math.round(event.durationMs),
  };
  if (typeof event.phaseDurationMs === 'number') payload.phaseDurationMs = Math.round(event.phaseDurationMs);
  if (event.result) payload.result = event.result;
  if (typeof event.status === 'number') payload.status = event.status;
  if (event.errorCategory) payload.errorCategory = event.errorCategory;
  console.info('[WhatsAppTokenSave]', JSON.stringify(payload));
}
