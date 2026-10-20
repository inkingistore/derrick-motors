import { config } from '../../../config';
import { fetchText } from '../../../lib/fetch-html';
import { assembleCandidate } from '../normalize';
import { extractVehiclesFromPage } from '../structured';
import type {
  DiscoveredCandidate,
  DiscoveryFetchOptions,
  DiscoverySearchItem,
  DiscoverySearchQuery,
  SearchCapability,
  SearchMode,
  SourceError,
  SourceSnapshot,
} from '../types';

/**
 * Shared machinery for page-reading adapters.
 *
 * Every page adapter does the same four things — fetch politely, read the page,
 * normalize what it found, and stay inside its budget — so that lives here and
 * an adapter body is only its own configuration and honest access note.
 */

export function emptySnapshot(note?: string): SourceSnapshot {
  return { candidates: [], errors: [], httpRequests: 0, skipped: 0, note: note ?? null };
}

export function configError(message: string): SourceSnapshot {
  return {
    candidates: [],
    errors: [{ stage: 'config', message, blocked: false }],
    httpRequests: 0,
    skipped: 0,
  };
}

function errorOf(stage: SourceError['stage'], message: string, sourceUrl?: string, blocked = false): SourceError {
  return { stage, message, sourceUrl: sourceUrl ?? null, blocked };
}

/** Reads a string list out of a source's stored configuration. */
export function stringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((v) => String(v ?? '').trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(/[\s,]+/)
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

/** Reads a boolean from configuration, accepting the string forms env vars arrive as. */
export function boolValue(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (/^(1|true|yes|on)$/i.test(value.trim())) return true;
    if (/^(0|false|no|off)$/i.test(value.trim())) return false;
  }
  return fallback;
}

export interface PageAdapterSpec {
  sourceKey: string;
  sourceName: string;
  /** Seeds from configuration; each is fetched once. */
  urls: string[];
  options: DiscoveryFetchOptions;
  /** Follow links found on a listing page, bounded by `maxPages`. */
  followLinks?: boolean;
  /** Only links matching this pattern are followed. */
  linkPattern?: RegExp;
  /** Pages that only ever describe one vehicle (used to skip listing heuristics). */
  detailOnly?: boolean;
}

export interface PageReadResult {
  candidates: DiscoveredCandidate[];
  errors: SourceError[];
  httpRequests: number;
  skipped: number;
  /** Every page actually fetched (after redirects), in read order. */
  pagesRead: string[];
}

/**
 * Normalizes one page's extracted fields into candidates.
 *
 * Candidates with no make *and* no model are dropped: a page whose title we
 * cannot even split is not a vehicle record, and emitting it would put an
 * unusable row in the review queue. Everything else is emitted even when
 * incomplete — missing specifications are the normal case and are what the
 * administrator fills in.
 */
export function candidatesFromPage(
  html: string,
  pageUrl: string,
  spec: PageAdapterSpec,
  errors: SourceError[]
): { candidates: DiscoveredCandidate[]; skipped: number } {
  const fields = extractVehiclesFromPage(html, pageUrl);
  const candidates: DiscoveredCandidate[] = [];
  let skipped = 0;

  for (const loose of fields) {
    const url = (loose.url ? safeResolve(loose.url, pageUrl) : null) ?? pageUrl;
    const images = loose.images.map((u) => safeResolve(u, pageUrl)).filter((u): u is string => !!u);

    const { candidate } = assembleCandidate({
      sourceKey: spec.sourceKey,
      sourceName: spec.sourceName,
      sourceUrl: url,
      externalId: externalIdFrom(url),
      title: loose.title ?? null,
      body: loose.body ?? null,
      make: loose.make,
      model: loose.model,
      variant: loose.variant,
      modelYear: loose.modelYear,
      mileage: loose.mileage,
      battery: loose.battery,
      range: loose.range,
      motorPower: loose.motorPower,
      transmission: loose.transmission,
      bodyStyle: loose.bodyStyle,
      color: loose.color,
      interiorColor: loose.interiorColor,
      seats: loose.seats,
      drivetrain: loose.drivetrain,
      condition: loose.condition,
      charging: loose.charging,
      price: loose.price,
      priceText: loose.priceText,
      powertrainText: loose.powertrainText,
      availabilityText: loose.availabilityText,
      vin: loose.vin,
      images,
    });

    if (!candidate.make && !candidate.model) {
      skipped += 1;
      errors.push(
        errorOf('normalize', `Could not identify a make or model on ${url}`, url)
      );
      continue;
    }

    candidates.push(candidate);
  }

  return { candidates, skipped };
}

function safeResolve(value: string, base: string): string | null {
  try {
    return new URL(value, base).toString();
  } catch {
    return null;
  }
}

/** A stable per-listing id taken from the source URL, so re-runs update in place. */
export function externalIdFrom(url: string): string | null {
  try {
    const parsed = new URL(url);
    // Path is the identity; the query string often carries tracking noise.
    const path = `${parsed.host}${parsed.pathname}`.replace(/\/+$/, '').toLowerCase();
    return path || null;
  } catch {
    return null;
  }
}

/**
 * Paths that are never a listing page. Without this, a listing index wastes its
 * whole page budget on the stylesheet and script links in the document head —
 * which is exactly what happened the first time a filtered search ran.
 */
const NON_PAGE_RE =
  /\.(?:css|js|mjs|cjs|json|map|xml|rss|atom|txt|pdf|zip|gz|rar|7z|png|jpe?g|gif|webp|avif|bmp|svg|ico|woff2?|ttf|otf|eot|mp4|webm|mp3|wav)$/i;

/** Extracts same-host links from a listing page, for the optional follow mode. */
export function extractLinks(html: string, pageUrl: string, pattern?: RegExp): string[] {
  const out = new Set<string>();
  const base = (() => {
    try {
      return new URL(pageUrl);
    } catch {
      return null;
    }
  })();
  if (!base) return [];

  const regex = /href=["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const raw = match[1];
    if (!raw || raw.startsWith('#') || raw.startsWith('javascript:') || raw.startsWith('mailto:')) continue;
    let resolved: URL;
    try {
      resolved = new URL(raw, pageUrl);
    } catch {
      continue;
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
    // Same host only: we are reading one source, not crawling the web.
    if (resolved.hostname !== base.hostname) continue;
    if (NON_PAGE_RE.test(resolved.pathname)) continue;
    if (pattern && !pattern.test(resolved.pathname)) continue;
    out.add(resolved.toString());
    if (out.size > 200) break;
  }
  return [...out];
}

/**
 * Fetches and reads a configured set of pages.
 *
 * Respects all three budgets: `maxPages` pages, `maxRecords` candidates, and
 * the polite per-host delay inside `fetchText`. A blocked or failed page is
 * recorded and skipped; it never aborts the run, because one dead URL in a
 * configuration should not cost the other nine.
 */
export async function readPages(spec: PageAdapterSpec): Promise<PageReadResult> {
  const candidates: DiscoveredCandidate[] = [];
  const errors: SourceError[] = [];
  const counter = spec.options.counter;
  const pagesRead: string[] = [];
  let httpRequests = 0;
  let skipped = 0;

  const queue = [...spec.urls];
  const visited = new Set<string>();

  while (queue.length && visited.size < spec.options.maxPages && candidates.length < spec.options.maxRecords) {
    const url = queue.shift() as string;
    if (visited.has(url)) continue;
    visited.add(url);

    const before = counter.count;
    const result = await fetchText(url, { counter, label: spec.sourceKey });
    httpRequests += counter.count - before;

    if (!result.ok) {
      const blocked = result.blocked;
      errors.push(
        errorOf(
          blocked ? (result.error?.startsWith('robots') ? 'robots' : 'blocked') : 'fetch',
          result.error ?? 'fetch failed',
          url,
          blocked
        )
      );
      continue;
    }

    const html = result.text ?? '';
    const finalUrl = result.url;
    pagesRead.push(finalUrl);
    const { candidates: pageCandidates, skipped: pageSkipped } = candidatesFromPage(html, finalUrl, spec, errors);
    skipped += pageSkipped;
    for (const candidate of pageCandidates) {
      if (candidates.length >= spec.options.maxRecords) break;
      candidates.push(candidate);
    }

    if (spec.followLinks) {
      for (const link of extractLinks(html, finalUrl, spec.linkPattern)) {
        if (visited.size + queue.length >= spec.options.maxPages) break;
        if (!visited.has(link)) queue.push(link);
      }
    }
  }

  return { candidates, errors, httpRequests, skipped, pagesRead };
}

/** The default page budget: the source's own limit, capped by global config. */
export function pageBudget(sourceConfig: Record<string, unknown>): number {
  const fromSource = Number(sourceConfig.maxPages);
  const n = Number.isFinite(fromSource) && fromSource > 0 ? fromSource : config.discovery.maxPagesPerRun;
  return Math.min(n, config.discovery.maxPagesPerRun);
}

/* ------------------------------------------------------------------ */
/* Keyword search over already-fetched candidates                      */
/* ------------------------------------------------------------------ */

/**
 * Search is deliberately separated into "how do we get the pages" (the adapter)
 * and "which of the listings on them match" (here). That split is what lets a
 * source without a real query endpoint still be searched honestly: the adapter
 * reads its configured pages, and this filters them — never the other way round.
 */

export interface NormalizedSearchQuery {
  tokens: string[];
  make: string | null;
  model: string | null;
  yearFrom: number | null;
  yearTo: number | null;
  powertrains: string[] | null;
}

export function normalizeSearchQuery(query: DiscoverySearchQuery): NormalizedSearchQuery {
  const num = (v: number | null | undefined): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;
  return {
    tokens: String(query.q ?? '')
      .split(/[\s,，、]+/)
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean),
    make: query.make ? String(query.make).trim().toLowerCase() : null,
    model: query.model ? String(query.model).trim().toLowerCase() : null,
    yearFrom: num(query.yearFrom),
    yearTo: num(query.yearTo),
    powertrains:
      query.powertrains && query.powertrains.length
        ? query.powertrains.map((p) => String(p).toUpperCase())
        : null,
  };
}

function candidateHaystack(candidate: DiscoveredCandidate): string {
  return [candidate.make, candidate.model, candidate.variant, candidate.sourceTitle, candidate.sourceText]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

/**
 * Whether a listing passes the query. Tokens are substring matches (so Chinese
 * text needs no tokenizer), and every token must appear — a narrow, predictable
 * rule that never invents a match.
 */
export function candidateMatchesQuery(candidate: DiscoveredCandidate, query: NormalizedSearchQuery): boolean {
  if (query.powertrains && !query.powertrains.includes(candidate.powertrainType)) return false;
  if (query.yearFrom != null && (candidate.modelYear == null || candidate.modelYear < query.yearFrom)) return false;
  if (query.yearTo != null && (candidate.modelYear == null || candidate.modelYear > query.yearTo)) return false;
  if (query.make && !(candidate.make ?? '').toLowerCase().includes(query.make)) return false;
  if (query.model && !(candidate.model ?? '').toLowerCase().includes(query.model)) return false;
  if (query.tokens.length) {
    const haystack = candidateHaystack(candidate);
    for (const token of query.tokens) if (!haystack.includes(token)) return false;
  }
  return true;
}

export function candidateToSearchItem(
  candidate: DiscoveredCandidate,
  origin: 'live' | 'filter',
  fallbackSourceName: string
): DiscoverySearchItem {
  return {
    sourceKey: candidate.sourceKey,
    sourceName: candidate.sourceName || fallbackSourceName,
    sourceUrl: candidate.sourceUrl,
    title: candidate.sourceTitle ?? null,
    make: candidate.make,
    model: candidate.model,
    variant: candidate.variant,
    modelYear: candidate.modelYear,
    powertrainType: candidate.powertrainType,
    availability: candidate.availabilityStatus,
    sourcePrice: candidate.sourcePrice,
    sourceCurrency: candidate.sourceCurrency,
    image: candidate.images.length ? candidate.images[0] : null,
    language: candidate.sourceLanguage ?? null,
    origin,
  };
}

/**
 * Builds a query URL from a source's `searchUrlTemplate`.
 *
 * Returns null when the template has no placeholder or is not an http(s) URL,
 * so a mistyped configuration degrades to "not searchable live" rather than
 * fetching something unintended.
 */
export function buildSearchUrl(template: string, q: string): string | null {
  const trimmed = String(template ?? '').trim();
  if (!trimmed) return null;
  const encoded = encodeURIComponent(q);
  let filled: string;
  if (trimmed.includes('{query}')) filled = trimmed.split('{query}').join(encoded);
  else if (trimmed.includes('{q}')) filled = trimmed.split('{q}').join(encoded);
  else return null;
  try {
    const url = new URL(filled);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * The mode a source actually runs in, as opposed to the one it advertises.
 *
 * `live` is only honoured when the capability carries verification evidence
 * *and* a usable `searchUrlTemplate` exists. A source that advertises live
 * search without a real query URL falls back to filtering its configured pages
 * rather than pretending it queried the site. Defined once so the adapter and
 * the search service can never disagree about what "live" means.
 */
export function effectiveSearchMode(
  capability: SearchCapability | undefined,
  sourceConfig: Record<string, unknown>
): SearchMode {
  if (!capability || capability.mode === 'none') return 'none';
  if (capability.mode === 'live' && capability.verifiedOn) {
    return buildSearchUrl(String(sourceConfig.searchUrlTemplate ?? ''), 'probe') ? 'live' : 'filter';
  }
  return 'filter';
}
