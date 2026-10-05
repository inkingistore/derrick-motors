import { config } from '../../config';

/**
 * Minimal outbound HTTP helper for provider adapters.
 *
 * Exists so that every provider gets the same timeout, retry/backoff and
 * user-agent behaviour, and so adapters never have to think about transport.
 */

export class ProviderHttpError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryable: boolean
  ) {
    super(message);
    this.name = 'ProviderHttpError';
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

export interface HttpJsonOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  retries?: number;
  query?: Record<string, string | number | boolean | undefined>;
}

/** Counts requests so the sync run can report provider load. */
export function createHttpCounter(): { count: number } {
  return { count: 0 };
}

export async function fetchJson(
  url: string,
  options: HttpJsonOptions = {},
  counter?: { count: number }
): Promise<unknown> {
  const {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = config.charging.requestTimeoutMs,
    retries = config.charging.maxRetries,
    query,
  } = options;

  const target = new URL(url);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) target.searchParams.set(key, String(value));
  }

  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      if (counter) counter.count += 1;

      const response = await fetch(target.toString(), {
        method,
        signal: controller.signal,
        headers: {
          accept: 'application/json',
          'user-agent': config.charging.userAgent,
          ...(body ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        const retryable = isRetryableStatus(response.status);
        throw new ProviderHttpError(
          `${method} ${target.pathname} -> ${response.status} ${detail.slice(0, 200)}`,
          response.status,
          retryable
        );
      }

      const text = await response.text();
      if (!text.trim()) return null;
      return JSON.parse(text) as unknown;
    } catch (err) {
      lastError = err;
      const retryable =
        err instanceof ProviderHttpError
          ? err.retryable
          : err instanceof Error && err.name === 'AbortError';

      if (!retryable || attempt === retries) break;
      // Exponential backoff with a small deterministic jitter.
      const backoff = config.charging.retryBaseMs * 2 ** attempt;
      await sleep(backoff + Math.floor(Math.random() * 200));
    } finally {
      clearTimeout(timer);
    }
  }

  if (lastError instanceof Error) throw lastError;
  throw new ProviderHttpError('Unknown provider transport failure', null, false);
}
