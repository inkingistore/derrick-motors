import { config } from '../config';

/**
 * `robots.txt` evaluation.
 *
 * Deliberately conservative, because the cost of the two mistakes is not
 * symmetric: skipping a page we were actually allowed to read costs one
 * listing, while reading a page we were told not to costs the source's trust
 * and possibly a legal complaint. Where the rules are unclear we skip.
 *
 * Standard behaviour implemented here:
 *  - `robots.txt` fetched per origin and cached for a short window.
 *  - Group selection: the most specific matching `User-agent` group wins, then
 *    `*`. `Allow` beats `Disallow` when both match, longest path wins.
 *  - `*` wildcards and `$` end-anchors in paths, which the major engines honour.
 *  - `2xx` → parse rules. `4xx` (typically 404) → no rules, everything allowed.
 *    `5xx` or a network failure → **disallowed**: an unreachable robots file is
 *    not permission.
 *  - `Crawl-delay` is respected when the source has no tighter configured gap.
 */

export interface RobotsDecision {
  allowed: boolean;
  reason: string;
  crawlDelaySec: number | null;
}

interface RobotsGroup {
  agents: string[];
  rules: Array<{ allow: boolean; path: string }>;
  crawlDelaySec: number | null;
}

interface RobotsRules {
  groups: RobotsGroup[];
  fetchedAt: number;
  /** Set when the file could not be read, in which case nothing is allowed. */
  unreachable: boolean;
}

/** Cache lifetime for a parsed robots.txt. Long enough to be polite, short
 *  enough that a changed policy is picked up the same day. */
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_BYTES = 512 * 1024;

const cache = new Map<string, RobotsRules>();

/** The product token we match against a robots group, e.g. `DerrickMotors-DiscoveryBot`. */
export function robotsUserAgent(): string {
  const ua = config.discovery.userAgent;
  const token = ua.split(/[\s/]/)[0];
  return token || 'DerrickMotors-DiscoveryBot';
}

function parseRobots(text: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  // `lastLineWasAgent` groups consecutive `User-agent` lines into one group,
  // which is the documented interpretation and a common parser bug.
  let lastLineWasAgent = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;

    const sep = line.indexOf(':');
    if (sep === -1) continue;
    const field = line.slice(0, sep).trim().toLowerCase();
    const value = line.slice(sep + 1).trim();

    if (field === 'user-agent') {
      if (!current || !lastLineWasAgent) {
        current = { agents: [], rules: [], crawlDelaySec: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastLineWasAgent = true;
      continue;
    }

    lastLineWasAgent = false;
    if (!current) continue;

    if (field === 'allow' || field === 'disallow') {
      // `Disallow:` with an empty value means "allow everything" — it is not a
      // rule, so it is skipped rather than stored as an empty path.
      if (value === '') continue;
      current.rules.push({ allow: field === 'allow', path: value });
      continue;
    }

    if (field === 'crawl-delay') {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelaySec = n;
    }
  }

  return groups;
}

/** Longest-match rule for a path, with `Allow` winning ties (RFC 9309). */
function longestMatch(rules: Array<{ allow: boolean; path: string }>, path: string): boolean | null {
  let best: { allow: boolean; length: number } | null = null;

  for (const rule of rules) {
    if (!matchesPath(rule.path, path)) continue;
    const length = rule.path.replace(/[*$]/g, '').length;
    if (!best || length > best.length) {
      best = { allow: rule.allow, length };
    } else if (length === best.length && rule.allow && !best.allow) {
      best = { allow: true, length };
    }
  }

  return best ? best.allow : null;
}

/**
 * Matches a robots path pattern against a concrete path.
 *
 * Supports `*` (any sequence) and a trailing `$` (end anchor), which is what
 * real-world robots files use. Patterns without a leading `/` are anchored at
 * the start of the path, matching how crawlers treat them.
 */
function matchesPath(pattern: string, path: string): boolean {
  let body = pattern;
  const anchored = body.endsWith('$');
  if (anchored) body = body.slice(0, -1);

  const escaped = body
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('[\\s\\S]*');

  const re = new RegExp(anchored ? `^${escaped}$` : `^${escaped}`);
  return re.test(path);
}

function selectGroup(groups: RobotsGroup[], userAgent: string): RobotsGroup | null {
  const ua = userAgent.toLowerCase();
  let bestSpecific: { group: RobotsGroup; length: number } | null = null;
  let wildcard: RobotsGroup | null = null;

  for (const group of groups) {
    for (const agent of group.agents) {
      if (agent === '*') {
        if (!wildcard) wildcard = group;
        continue;
      }
      if (ua.includes(agent) && (!bestSpecific || agent.length > bestSpecific.length)) {
        bestSpecific = { group, length: agent.length };
      }
    }
  }

  return bestSpecific?.group ?? wildcard;
}

async function loadRobots(origin: string): Promise<RobotsRules> {
  const cached = cache.get(origin);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return cached;

  const url = new URL('/robots.txt', origin).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.discovery.requestTimeoutMs);

  try {
    const response = await fetch(url, {
      headers: { 'user-agent': config.discovery.userAgent, accept: 'text/plain,*/*' },
      signal: controller.signal,
      redirect: 'follow',
    });

    if (response.status >= 500) {
      // An unreachable robots file is not permission.
      const rules: RobotsRules = { groups: [], fetchedAt: Date.now(), unreachable: true };
      cache.set(origin, rules);
      return rules;
    }

    if (!response.ok) {
      // 4xx (usually 404) means no restrictions were published.
      const rules: RobotsRules = { groups: [], fetchedAt: Date.now(), unreachable: false };
      cache.set(origin, rules);
      return rules;
    }

    const text = (await response.text()).slice(0, MAX_BYTES);
    const rules: RobotsRules = { groups: parseRobots(text), fetchedAt: Date.now(), unreachable: false };
    cache.set(origin, rules);
    return rules;
  } catch {
    // Timeout, DNS failure, TLS error: treat as unreadable, which means "no".
    const rules: RobotsRules = { groups: [], fetchedAt: Date.now(), unreachable: true };
    cache.set(origin, rules);
    return rules;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Decides whether a URL may be fetched.
 *
 * Only `http:` and `https:` are ever allowed, and the check is against the
 * URL's own origin, so a rule published by one host cannot be borrowed to
 * justify a fetch from another.
 */
export async function canFetch(url: string): Promise<RobotsDecision> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { allowed: false, reason: 'malformed-url', crawlDelaySec: null };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allowed: false, reason: `unsupported-protocol:${parsed.protocol}`, crawlDelaySec: null };
  }

  const rules = await loadRobots(parsed.origin);
  if (rules.unreachable) {
    return { allowed: false, reason: 'robots-unreachable', crawlDelaySec: null };
  }

  const group = selectGroup(rules.groups, robotsUserAgent());
  if (!group) {
    return { allowed: true, reason: 'no-matching-group', crawlDelaySec: null };
  }

  const path = `${parsed.pathname}${parsed.search}`;
  const verdict = longestMatch(group.rules, path);
  return {
    allowed: verdict !== false,
    reason: verdict === false ? 'disallowed-by-robots' : 'allowed-by-robots',
    crawlDelaySec: group.crawlDelaySec,
  };
}

/** Clears the cache. Used by tests and by the admin "re-check sources" action. */
export function clearRobotsCache(): void {
  cache.clear();
}
