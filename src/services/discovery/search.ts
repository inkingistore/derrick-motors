import { config } from '../../config';
import { discoveryLinks, discoverySources, type SourceRow } from '../../db/discovery';
import { DISCOVERY_PROVIDERS, searchCapabilityOf } from './providers';
import { effectiveSearchMode } from './providers/shared';
import type {
  DiscoveryFetchOptions,
  DiscoverySearchItem,
  DiscoverySearchQuery,
  DiscoverySourceAdapter,
  SearchCapability,
  SearchMode,
} from './types';

/**
 * Search across the configured sources.
 *
 * The honesty rule this module exists to keep: a result says how it was found.
 * A source is `live` only when a real query URL has been verified, otherwise
 * its configured pages are read and filtered, and the exact pages are reported
 * with the result. Nothing here implies a whole site was searched.
 *
 * Equally, nothing here invents a listing: every item comes from a page (or
 * feed) the adapter actually read, and every source that did not run is listed
 * with the reason it did not — never silently dropped.
 */

export interface SearchSourceReport {
  sourceKey: string;
  sourceName: string;
  /** How this source searches: a verified live query, page filtering, or not at all. */
  mode: SearchMode;
  searched: boolean;
  skippedReason: string | null;
  /** Every page actually read (after redirects), so a filtered result can be trusted. */
  pagesRead: string[];
  items: number;
  verifiedOn: string | null;
  verificationNote: string | null;
  errors: string[];
  /** Whether the per-source page cap stopped this source early. */
  capped: boolean;
}

export interface SearchCounts {
  live: number;
  filtered: number;
  skipped: number;
  items: number;
  /** Items not already held as a draft, i.e. the ones that can be imported. */
  importable: number;
}

export interface SearchResult {
  query: {
    q: string;
    make: string | null;
    model: string | null;
    yearFrom: number | null;
    yearTo: number | null;
    powertrains: string[];
  };
  items: DiscoverySearchItem[];
  sources: SearchSourceReport[];
  counts: SearchCounts;
  httpRequests: number;
  truncated: boolean;
  limits: {
    maxSources: number;
    maxResults: number;
    maxPerSource: number;
    maxImportBatch: number;
  };
}

export interface SearchOptions {
  /** Restrict the search to these sources. Omitted means every searchable source. */
  sourceKeys?: string[];
}

function parseConfig(row: SourceRow | null): Record<string, unknown> {
  if (!row?.config_json) return {};
  try {
    const parsed = JSON.parse(row.config_json) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // A malformed config is treated as empty: the adapter reports the missing
    // keys it needs rather than the whole search failing.
  }
  return {};
}

/**
 * The reason a source will not be searched, or null when it will be.
 *
 * Ordered so the most specific, most useful reason wins: a disabled source says
 * it is disabled, not that it is unsearchable.
 */
function skipReason(
  provider: DiscoverySourceAdapter,
  row: SourceRow | null,
  capability: SearchCapability,
  selected: string[] | undefined
): string | null {
  if (selected && selected.length && !selected.includes(provider.key)) {
    return 'Not selected for this search.';
  }
  if (!provider.isConfigured()) {
    return 'Not runnable on this deployment.';
  }
  if (!row) {
    return 'Not registered yet.';
  }
  if (row.enabled !== 1) {
    return 'Disabled — enable it on the Sources tab to search it.';
  }
  if (capability.mode === 'none') {
    return capability.verificationNote ?? 'This source is not searchable.';
  }
  if (!provider.searchVehicles) {
    return 'This source has no search implementation.';
  }
  return null;
}

function reportFor(
  provider: DiscoverySourceAdapter,
  row: SourceRow | null,
  selected: string[] | undefined
): SearchSourceReport {
  const capability = searchCapabilityOf(provider);
  return {
    sourceKey: provider.key,
    sourceName: provider.displayName,
    mode: effectiveSearchMode(capability, parseConfig(row)),
    searched: false,
    skippedReason: skipReason(provider, row, capability, selected),
    pagesRead: [],
    items: 0,
    verifiedOn: capability.verifiedOn,
    verificationNote: capability.verificationNote,
    errors: [],
    capped: false,
  };
}

/**
 * Which sources are live, which are filtered, and why the rest are skipped.
 * Reads no source, so the UI can show this before a search runs.
 */
export async function listSearchSources(sourceKeys?: string[]): Promise<SearchSourceReport[]> {
  const rows = new Map((await discoverySources.all()).map((r) => [r.source_key, r]));
  return DISCOVERY_PROVIDERS.map((provider) => reportFor(provider, rows.get(provider.key) ?? null, sourceKeys));
}

export async function searchVehicleSources(
  query: DiscoverySearchQuery,
  options: SearchOptions = {}
): Promise<SearchResult> {
  const limits = config.discovery.search;
  const rows = new Map((await discoverySources.all()).map((r) => [r.source_key, r]));

  // BEV-only by default, exactly as a scheduled run is. "Show all powertrains"
  // is an explicit administrator choice signalled by an empty list, never the
  // default (which is `undefined`).
  const powertrains =
    query.powertrains === undefined
      ? config.discovery.allowedPowertrains
      : query.powertrains.map((p) => String(p).toUpperCase());

  const maxPerSource = Math.max(1, Math.min(query.limit ?? limits.maxPerSource, limits.maxPerSource));
  const effectiveQuery: DiscoverySearchQuery = { ...query, powertrains, limit: maxPerSource };

  const reports: SearchSourceReport[] = [];
  const items: DiscoverySearchItem[] = [];
  let httpRequests = 0;
  let searchedSources = 0;
  let truncated = false;

  for (const provider of DISCOVERY_PROVIDERS) {
    const row = rows.get(provider.key) ?? null;
    const report = reportFor(provider, row, options.sourceKeys);

    if (report.skippedReason) {
      reports.push(report);
      continue;
    }

    if (searchedSources >= limits.maxSources) {
      report.skippedReason = `Reached the ${limits.maxSources}-source limit for one search.`;
      reports.push(report);
      continue;
    }

    searchedSources += 1;
    const counter = { count: 0 };
    const fetchOptions: DiscoveryFetchOptions = {
      since: row?.last_success_at ?? null,
      maxRecords: maxPerSource * 2,
      maxPages: limits.maxPagesPerSource,
      config: parseConfig(row),
      counter,
    };

    try {
      const snapshot = await provider.searchVehicles!(effectiveQuery, fetchOptions);
      report.searched = true;
      report.pagesRead = snapshot.pagesRead ?? [];
      report.errors = snapshot.errors.map((error) => error.message);
      report.items = snapshot.items.length;
      report.capped = snapshot.items.length >= maxPerSource;
      httpRequests += snapshot.httpRequests || counter.count;

      for (const item of snapshot.items) {
        if (items.length >= limits.maxResults) {
          truncated = true;
          break;
        }
        items.push(item);
      }

      // A source that reported a live query but produced items tagged
      // otherwise would be mislabelling them, so trust the items themselves.
      const origin = snapshot.items[0]?.origin;
      if (origin) report.mode = origin;
    } catch (err) {
      report.errors = [(err as Error).message];
      report.skippedReason = `Search failed: ${(err as Error).message}`;
    }

    reports.push(report);
  }

  // Flag what is already held, so the same listing is not pulled in twice.
  const trimmed = (url: string): string => url.replace(/\/+$/, '');
  const lookupUrls = [...new Set(items.flatMap((item) => [item.sourceUrl, trimmed(item.sourceUrl)]))];
  const existing = await discoveryLinks.findBySourceUrls(lookupUrls);
  for (const item of items) {
    item.alreadyImported = existing.has(item.sourceUrl) || existing.has(trimmed(item.sourceUrl));
  }

  const importable = items.filter((item) => !item.alreadyImported).length;
  const counts: SearchCounts = {
    live: reports.filter((r) => r.searched && r.mode === 'live').length,
    filtered: reports.filter((r) => r.searched && r.mode === 'filter').length,
    skipped: reports.filter((r) => !r.searched).length,
    items: items.length,
    importable,
  };

  return {
    query: {
      q: String(query.q ?? ''),
      make: query.make ?? null,
      model: query.model ?? null,
      yearFrom: typeof query.yearFrom === 'number' ? query.yearFrom : null,
      yearTo: typeof query.yearTo === 'number' ? query.yearTo : null,
      powertrains,
    },
    items,
    sources: reports,
    counts,
    httpRequests,
    truncated,
    limits: {
      maxSources: limits.maxSources,
      maxResults: limits.maxResults,
      maxPerSource: limits.maxPerSource,
      maxImportBatch: limits.maxImportBatch,
    },
  };
}
