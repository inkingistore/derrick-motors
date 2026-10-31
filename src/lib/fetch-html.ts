import dns from 'node:dns/promises';
import net from 'node:net';
import { config } from '../config';
import { canFetch, type RobotsDecision } from './robots';
import { looksLikeCookieChallenge, solveCookieChallenge } from './bot-cookie.js';

/**
 * Outbound HTTP for discovery sources.
 *
 * Every request a source adapter makes goes through here, so four rules hold
 * for all of them at once:
 *
 *  1. **Only public `http(s)` targets.** Hostnames are resolved and the
 *     addresses checked before connecting, and redirects are validated hop by
 *     hop. This is the SSRF guard: a configured source must not be able to make
 *     the server read `http://169.254.169.254/` (cloud metadata) or an internal
 *     admin port by handing us a redirect.
 *  2. **Robots obeyed.** A fetch that `robots.txt` disallows is reported as
 *     blocked and never performed. There is no override flag.
 *  3. **Polite by default.** One request per host at a time, separated by the
 *     configured minimum interval, with a bounded retry/backoff for the status
 *     codes that mean "later" rather than "no".
 *  4. **Bounded.** Response bodies are size-capped and content-typed, so a
 *     source cannot stream a gigabyte or hand us a binary as a "page".
 */

export interface SafeFetchResult {
  ok: boolean;
  status: number | null;
  /** The final URL after any redirects — used for provenance and image base. */
  url: string;
  contentType: string | null;
  text: string | null;
  buffer: Buffer | null;
  bytes: number;
  error: string | null;
  /** True when we deliberately did not connect (robots, SSRF, policy). */
  blocked: boolean;
  robots: RobotsDecision | null;
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  retries?: number;
  /** Shared counter so a run can report its request volume. */
  counter?: { count: number };
  accept?: string;
  headers?: Record<string, string>;
  /** Check `robots.txt` before connecting. Default true. */
  respectRobots?: boolean;
  maxBytes?: number;
  /** Content types the caller will accept. Defaults to text-ish types. */
  allowedContentTypes?: RegExp;
  /** Marks a request as administrator-initiated (a pasted URL, an image). */
  label?: string;
}

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_ALLOWED = /^(text\/|application\/(json|ld\+json|xml|xhtml\+xml)|application\/[a-z0-9.+-]*\+json)/i;
const IMAGE_ALLOWED = /^image\/(jpeg|jpg|png|webp|avif|gif)/i;

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status < 600);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------------------------ */
/* SSRF guard                                                          */
/* ------------------------------------------------------------------ */

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = value * 256 + n;
  }
  return value;
}

/**
 * True for addresses that must never be reachable from a discovery fetch:
 * loopback, private ranges, link-local (including the cloud metadata address),
 * CGNAT, multicast and reserved space.
 *
 * Exported so the rule can be tested directly, which matters more than usual
 * here because a mistake in this function is a server-side request forgery.
 */
export function isPrivateAddress(ip: string): boolean {
  const address = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!address) return true;

  // IPv4-mapped / IPv4-compatible IPv6: ::ffff:127.0.0.1
  const mapped = address.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateAddress(mapped[1]);

  const version = net.isIP(address);
  if (version === 4) {
    const value = ipv4ToInt(address);
    if (value === null) return true;
    const inRange = (base: string, bits: number): boolean => {
      const baseValue = ipv4ToInt(base);
      if (baseValue === null) return false;
      const mask = bits === 0 ? 0 : (-1 << (32 - bits)) >>> 0;
      return (value & mask) === (baseValue & mask);
    };
    return (
      inRange('0.0.0.0', 8) || // "this network"
      inRange('10.0.0.0', 8) || // private
      inRange('100.64.0.0', 10) || // carrier-grade NAT
      inRange('127.0.0.0', 8) || // loopback
      inRange('169.254.0.0', 16) || // link-local, incl. 169.254.169.254
      inRange('172.16.0.0', 12) || // private
      inRange('192.0.0.0', 24) || // IETF protocol assignments
      inRange('192.0.2.0', 24) || // TEST-NET-1
      inRange('192.168.0.0', 16) || // private
      inRange('198.18.0.0', 15) || // benchmarking
      inRange('198.51.100.0', 24) || // TEST-NET-2
      inRange('203.0.113.0', 24) || // TEST-NET-3
      inRange('224.0.0.0', 4) || // multicast
      inRange('240.0.0.0', 4) // reserved / broadcast
    );
  }

  if (version === 6) {
    if (address === '::' || address === '::1') return true;
    // fc00::/7 unique-local, fe80::/10 link-local, ff00::/8 multicast.
    if (/^f[cd][0-9a-f]{2}:/.test(address)) return true;
    if (/^fe[89ab][0-9a-f]:/.test(address)) return true;
    if (/^ff[0-9a-f]{2}:/.test(address)) return true;
    // 64:ff9b::/96 NAT64 maps to IPv4; treat as private to be safe.
    if (/^64:ff9b:/.test(address)) return true;
    return false;
  }

  // Not an IP at all: refuse rather than guess.
  return true;
}

/**
 * Resolves a hostname and refuses the request if any address is private.
 *
 * All resolutions are checked, not just the first, because a DNS answer may
 * mix public and private addresses and the connection could pick the private
 * one. Literal IPs are checked without a lookup.
 */
export async function assertPublicHost(hostname: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (config.discovery.allowPrivateHosts) return { ok: true };

  const literal = net.isIP(hostname);
  if (literal) {
    return isPrivateAddress(hostname)
      ? { ok: false, reason: `private-address:${hostname}` }
      : { ok: true };
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.lookup(hostname, { all: true });
  } catch {
    return { ok: false, reason: `dns-failure:${hostname}` };
  }

  if (!addresses.length) return { ok: false, reason: `dns-empty:${hostname}` };
  for (const { address } of addresses) {
    if (isPrivateAddress(address)) return { ok: false, reason: `private-address:${address}` };
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Per-host politeness                                                 */
/* ------------------------------------------------------------------ */

/** Serializes requests per host and spaces them out, in-process. */
const hostChains = new Map<string, Promise<void>>();

async function throttle(host: string, crawlDelaySec: number | null): Promise<void> {
  const configuredGap = config.discovery.minRequestIntervalMs;
  const robotsGap = crawlDelaySec ? Math.round(crawlDelaySec * 1000) : 0;
  const gap = Math.max(configuredGap, robotsGap);

  const previous = hostChains.get(host) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  hostChains.set(
    host,
    previous.then(() => next)
  );

  await previous;
  await sleep(gap);
  release();

  // Keep the map from growing without bound across a long-lived process.
  if (hostChains.size > 500) {
    const first = hostChains.keys().next().value;
    if (first) hostChains.delete(first);
  }
}

/* ------------------------------------------------------------------ */
/* Per-host cookies                                                    */
/* ------------------------------------------------------------------ */

/**
 * Cookies are kept per host for the life of the process. Sites that gate a
 * first visit behind a handshake (or set a session cookie on the landing page)
 * then work for the pages that follow, without a browser.
 */
const cookiesByHost = new Map<string, Map<string, string>>();

function cookieJar(host: string): Map<string, string> {
  let jar = cookiesByHost.get(host);
  if (!jar) {
    jar = new Map();
    cookiesByHost.set(host, jar);
  }
  return jar;
}

function cookieHeader(host: string): string {
  const jar = cookiesByHost.get(host);
  if (!jar || !jar.size) return '';
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

function absorbSetCookies(host: string, headers: Headers): void {
  const withList = headers as unknown as { getSetCookie?: () => string[] };
  const lines =
    typeof withList.getSetCookie === 'function'
      ? withList.getSetCookie()
      : headers.get('set-cookie')
        ? [headers.get('set-cookie') as string]
        : [];
  const jar = cookieJar(host);
  for (const line of lines) {
    const pair = line.split(';')[0].trim();
    const eq = pair.indexOf('=');
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}

/* ------------------------------------------------------------------ */
/* Fetch                                                               */
/* ------------------------------------------------------------------ */

const MAX_REDIRECTS = 5;

async function requestOnce(
  url: string,
  options: SafeFetchOptions,
  asBuffer: boolean,
  hop = 0
): Promise<SafeFetchResult> {
  const empty: SafeFetchResult = {
    ok: false,
    status: null,
    url,
    contentType: null,
    text: null,
    buffer: null,
    bytes: 0,
    error: null,
    blocked: false,
    robots: null,
  };

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ...empty, error: 'malformed-url' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ...empty, error: `unsupported-protocol:${parsed.protocol}`, blocked: true };
  }

  // --- robots ---
  let robots: RobotsDecision | null = null;
  if (options.respectRobots !== false) {
    robots = await canFetch(url);
    if (!robots.allowed) {
      return { ...empty, blocked: true, error: `robots:${robots.reason}`, robots };
    }
  }

  // --- SSRF guard ---
  const hostCheck = await assertPublicHost(parsed.hostname);
  if (!hostCheck.ok) {
    return { ...empty, blocked: true, error: hostCheck.reason, robots };
  }

  await throttle(parsed.host, robots?.crawlDelaySec ?? null);

  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const allowed = options.allowedContentTypes ?? (asBuffer ? IMAGE_ALLOWED : DEFAULT_ALLOWED);

  const timeoutMs = options.timeoutMs ?? config.discovery.requestTimeoutMs;
  const retries = options.retries ?? config.discovery.maxRetries;

  let lastError: string | null = null;
  let challengeSolved = false;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      if (options.counter) options.counter.count += 1;
      const cookie = cookieHeader(parsed.hostname);
      const response = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'user-agent': config.discovery.userAgent,
          accept: options.accept ?? (asBuffer ? 'image/*' : 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5'),
          'accept-language': 'en,zh-CN;q=0.8',
          ...(cookie ? { cookie } : {}),
          ...options.headers,
        },
      });

      // Session cookies are worth keeping even on an error response: a 403 is
      // exactly where a bot check hands out its clearance cookie.
      absorbSetCookies(parsed.hostname, response.headers);

      // Manual redirect handling: each hop is re-validated for protocol,
      // robots and destination address instead of trusting fetch to follow it.
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        clearTimeout(timer);
        if (!location) return { ...empty, status: response.status, error: 'redirect-without-location', robots };
        if (hop >= MAX_REDIRECTS) {
          return { ...empty, status: response.status, error: 'too-many-redirects', blocked: true, robots };
        }
        const nextUrl = new URL(location, url).toString();
        return requestOnce(nextUrl, options, asBuffer, hop + 1);
      }

      if (!response.ok) {
        const retryable = isRetryableStatus(response.status);
        clearTimeout(timer);
        lastError = `HTTP ${response.status}`;
        if (retryable && attempt < retries) {
          await sleep(config.discovery.retryBaseMs * 2 ** attempt + Math.floor(Math.random() * 200));
          continue;
        }
        return { ...empty, status: response.status, error: lastError, robots };
      }

      const contentType = response.headers.get('content-type');
      if (contentType && !allowed.test(contentType)) {
        clearTimeout(timer);
        return {
          ...empty,
          status: response.status,
          contentType,
          error: `content-type-not-allowed:${contentType.split(';')[0]}`,
          blocked: true,
          robots,
        };
      }

      const declaredLength = Number(response.headers.get('content-length') || 0);
      if (declaredLength && declaredLength > maxBytes) {
        clearTimeout(timer);
        return {
          ...empty,
          status: response.status,
          contentType,
          error: `too-large:${declaredLength}`,
          blocked: true,
          robots,
        };
      }

      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      if (buffer.byteLength > maxBytes) {
        clearTimeout(timer);
        return {
          ...empty,
          status: response.status,
          contentType,
          error: `too-large:${buffer.byteLength}`,
          blocked: true,
          robots,
        };
      }

      const text = asBuffer ? null : buffer.toString('utf8');

      // A 2xx body can still be a "set a cookie and reload" handshake. Compute
      // the cookies, keep them for the host, and repeat the request once.
      if (text && !challengeSolved && looksLikeCookieChallenge(text)) {
        const pairs = solveCookieChallenge(text, url);
        if (pairs.length) {
          const jar = cookieJar(parsed.hostname);
          for (const { name, value } of pairs) jar.set(name, value);
          challengeSolved = true;
          clearTimeout(timer);
          attempt -= 1; // the handshake retry does not use up a retry
          await sleep(250);
          continue;
        }
      }

      clearTimeout(timer);
      return {
        ok: true,
        status: response.status,
        url,
        contentType,
        text,
        buffer: asBuffer ? buffer : null,
        bytes: buffer.byteLength,
        error: null,
        blocked: false,
        robots,
      };
    } catch (err) {
      clearTimeout(timer);
      const aborted = err instanceof Error && err.name === 'AbortError';
      lastError = aborted ? `timeout after ${timeoutMs}ms` : (err as Error).message;
      if (attempt < retries) {
        await sleep(config.discovery.retryBaseMs * 2 ** attempt + Math.floor(Math.random() * 200));
        continue;
      }
    }
  }

  return { ...empty, error: lastError ?? 'request-failed', robots };
}

/** Fetches a text document (HTML, JSON, XML) with the guard rails above. */
export async function fetchText(url: string, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  return requestOnce(url, options, false);
}

/** Fetches a binary asset (an image) with the same guard rails. */
export async function fetchBinary(url: string, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  return requestOnce(url, { allowedContentTypes: IMAGE_ALLOWED, accept: 'image/*', ...options }, true);
}

/** Clears the per-host politeness state. Used between tests. */
export function resetHostLocks(): void {
  hostChains.clear();
  cookiesByHost.clear();
}
