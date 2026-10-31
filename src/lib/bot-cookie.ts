import vm from 'node:vm';

/**
 * Cookie "challenge" pages.
 *
 * Several marketplaces answer a first request with a small HTML document whose
 * only job is to set one or two cookies from a script and reload the page:
 *
 *   <script>document.cookie = "gate=...;"; location.href = location.href;</script>
 *
 * The document is a couple of kilobytes, so a byte-length check alone treats it
 * as a normal page and extraction silently finds no vehicles. This module
 * recognises that shape and computes the cookies the way a browser would.
 *
 * The script is untrusted input, so it runs in a `vm` context that exposes no
 * host objects beyond a write-only cookie jar, a fake location, and no-op
 * timers. Scripts that do not look like a cookie handshake are never executed,
 * and both script size and runtime are bounded.
 */

export interface CookiePair {
  name: string;
  value: string;
}

/** A challenge page is small by definition; anything larger is a real page. */
const MAX_CHALLENGE_BYTES = 64 * 1024;
const MAX_SCRIPT_CHARS = 16 * 1024;
const MAX_COOKIES = 8;
const MAX_VALUE_CHARS = 1024;
const SOLVE_TIMEOUT_MS = 1000;

const WRITES_COOKIE = /cookie/i;
const RELOADS = /location\s*\.\s*(?:href\s*=\s*location\s*\.\s*href|reload\s*\(|replace\s*\()/;
const HAS_SCRIPT = /<script\b/i;

const COOKIE_NAME = /^[A-Za-z0-9_.-]+$/;

/** Visible text with scripts, styles and tags removed. */
function visibleText(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scriptText(html: string): string {
  return [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');
}

/**
 * True when a response body is the tiny "set a cookie and reload" handshake
 * rather than content. Deliberately conservative: it must be a small document
 * with no meaningful visible text, whose scripts mention cookies and either
 * reload the page or write `document.cookie`.
 *
 * Obfuscated handshakes index `document` with a computed key, so the check looks
 * for the word "cookie" in the script rather than a literal assignment.
 */
export function looksLikeCookieChallenge(html: string): boolean {
  if (!html || html.length > MAX_CHALLENGE_BYTES) return false;
  if (!HAS_SCRIPT.test(html)) return false;
  if (visibleText(html).length > 200) return false;

  const scripts = scriptText(html);
  if (!scripts || scripts.length > MAX_SCRIPT_CHARS * 4) return false;
  if (!WRITES_COOKIE.test(scripts)) return false;
  return RELOADS.test(scripts) || /document\s*\.\s*cookie/.test(scripts) || /setTimeout/.test(scripts);
}

/**
 * Computes the cookies a challenge page would set, or `[]` when the body is not
 * one. Never throws: an unsolvable challenge is reported as no cookies so the
 * caller can carry on and fail loudly at the extraction step.
 */
export function solveCookieChallenge(html: string, pageUrl: string): CookiePair[] {
  if (!looksLikeCookieChallenge(html)) return [];

  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const written: string[] = [];

  for (const source of scripts) {
    if (!source.trim() || source.length > MAX_SCRIPT_CHARS) continue;
    try {
      runInSandbox(source, pageUrl, written);
    } catch {
      // A script that throws or times out simply yields no cookies.
    }
    if (written.length >= MAX_COOKIES) break;
  }

  return parseCookieWrites(written);
}

function runInSandbox(source: string, pageUrl: string, written: string[]): void {
  const location = { href: pageUrl, replace() {}, reload() {}, assign() {} };
  const document: Record<string, unknown> = { location };
  Object.defineProperty(document, 'cookie', {
    get: () => written.join('; '),
    set: (value: unknown) => {
      if (typeof value === 'string' && written.length < MAX_COOKIES) written.push(value);
    },
  });

  const noop = () => {};
  const sandbox: Record<string, unknown> = {
    document,
    location,
    navigator: { userAgent: 'Mozilla/5.0' },
    setTimeout: noop,
    clearTimeout: noop,
    setInterval: noop,
    console: { log: noop, warn: noop, error: noop, info: noop, debug: noop },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const context = vm.createContext(sandbox, { name: 'cookie-challenge' });
  vm.runInContext(source, context, { timeout: SOLVE_TIMEOUT_MS, displayErrors: false });
}

/**
 * Turns `document.cookie` assignments into pairs. Each assignment is normally a
 * single `name=value;` (attributes are rare in a handshake), but `;`-separated
 * pairs are accepted too.
 */
function parseCookieWrites(writes: string[]): CookiePair[] {
  const out = new Map<string, string>();

  for (const write of writes) {
    for (const part of String(write).split(';')) {
      const pair = part.trim().replace(/;$/, '');
      if (!pair || pair.length > MAX_VALUE_CHARS) continue;
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!COOKIE_NAME.test(name)) continue;
      // Attribute names can appear when a script writes them alongside a cookie.
      if (/^(path|domain|expires|max-age|samesite|secure|httponly)$/i.test(name)) continue;
      out.set(name, value);
      if (out.size >= MAX_COOKIES) break;
    }
  }

  return [...out.entries()].map(([name, value]) => ({ name, value }));
}
