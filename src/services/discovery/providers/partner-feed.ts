import { config } from '../../../config';
import { fetchText } from '../../../lib/fetch-html';
import { assembleCandidate } from '../normalize';
import { findVehicleObjects, fromStateObject } from '../structured';
import type {
  DiscoveredCandidate,
  DiscoveryFetchOptions,
  DiscoverySearchQuery,
  DiscoverySearchSnapshot,
  DiscoverySourceAdapter,
  SourceError,
  SourceSnapshot,
} from '../types';
import { candidateMatchesQuery, candidateToSearchItem, configError, normalizeSearchQuery } from './shared';

/**
 * Authorized partner feed.
 *
 * The preferred route for any large commercial source: the operator gives you a
 * URL (and usually a token) that returns their inventory as JSON. Because the
 * feed is authorized, reading it is the intended use, which is why this adapter
 * exists alongside the blocked marketplace entries — the answer to "we want
 * Alibaba data" is a partnership, and this is where it plugs in.
 *
 * Configuration (`discovery_sources.config_json`):
 *   {
 *     "feedUrl": "https://partner.example/api/inventory.json",
 *     "headers": { "authorization": "Bearer …" },   // optional, stored server-side
 *     "itemsPath": "data.items"                      // optional, dot path to the array
 *   }
 *
 * Nothing is assumed about the feed's field names: each item is mapped with the
 * same loose mapper used for page data, so a partner feed and a manufacturer
 * page describing the same car produce the same candidate.
 */
export const partnerFeedAdapter: DiscoverySourceAdapter = {
  key: 'partner-feed',
  displayName: 'Authorized partner feed (JSON)',
  kind: 'directory',
  tier: 'tier1',
  baseUrl: '',
  language: 'unknown',
  country: null,
  accessMode: 'authorized-feed',
  robotsPolicy: 'respect',
  licenseNote: 'Use only with a feed you are authorized to consume.',
  accessNote:
    'Reads a JSON inventory feed supplied to you under an agreement with the source. Add the feed URL and, if the partner issued one, the authorization header in this source’s configuration. ' +
    'This is the supported route for marketplaces that do not permit crawling.',

  capabilities: {
    authorizedFeed: true,
    requiresCredentials: true,
    configKeys: 'feedUrl, headers, itemsPath',
  },

  search: {
    mode: 'filter',
    verifiedOn: null,
    verificationNote:
      'Reads the authorized JSON feed and filters its items. It is not a server-side query; a feed is searched as the pages it contains, nothing more.',
  },

  isConfigured(): boolean {
    return true;
  },

  async fetchSnapshot(options: DiscoveryFetchOptions): Promise<SourceSnapshot> {
    const feedUrl = String(options.config.feedUrl ?? '').trim();
    if (!feedUrl) {
      return configError('No feedUrl configured. Add the feed URL issued by the partner.');
    }

    const headers: Record<string, string> = {};
    const rawHeaders = options.config.headers;
    if (rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)) {
      for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
        if (v === null || v === undefined || v === '') continue;
        headers[k] = String(v);
      }
    }

    const errors: SourceError[] = [];
    const before = options.counter.count;
    const result = await fetchText(feedUrl, {
      counter: options.counter,
      headers,
      accept: 'application/json',
      label: this.key,
    });
    const httpRequests = options.counter.count - before;

    if (!result.ok) {
      errors.push({
        stage: result.blocked ? 'blocked' : 'fetch',
        message: result.error ?? 'feed fetch failed',
        sourceUrl: feedUrl,
        blocked: result.blocked,
      });
      return { candidates: [], errors, httpRequests, skipped: 0 };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(result.text ?? '');
    } catch (err) {
      errors.push({
        stage: 'parse',
        message: `Feed is not valid JSON: ${(err as Error).message}`,
        sourceUrl: feedUrl,
      });
      return { candidates: [], errors, httpRequests, skipped: 0 };
    }

    const items = selectItems(parsed, String(options.config.itemsPath ?? '').trim());
    if (!items.length) {
      return {
        candidates: [],
        errors,
        httpRequests,
        skipped: 0,
        note: 'Feed responded but contained no recognizable vehicle objects.',
      };
    }

    const candidates: DiscoveredCandidate[] = [];
    let skipped = 0;

    for (const item of items) {
      if (candidates.length >= options.maxRecords) break;
      const loose = fromStateObject(item, feedUrl);
      if (!loose) {
        skipped += 1;
        continue;
      }

      const sourceUrl = loose.url || itemUrl(item, feedUrl);
      const { candidate } = assembleCandidate({
        sourceKey: this.key,
        sourceName: this.displayName,
        sourceUrl,
        externalId: feedItemId(item),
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
        seats: loose.seats,
        vin: loose.vin,
        condition: loose.condition,
        price: loose.price,
        priceText: loose.priceText,
        powertrainText: loose.powertrainText,
        images: loose.images,
      });

      if (!candidate.make && !candidate.model) {
        skipped += 1;
        errors.push({ stage: 'normalize', message: `Feed item has no identifiable make or model`, sourceUrl });
        continue;
      }

      candidates.push(candidate);
    }

    return { candidates, errors, httpRequests, skipped };
  },

  /**
   * Keyword search over the authorized feed.
   *
   * The feed is fetched exactly as a normal run reads it and its items are
   * filtered here, because no partner query endpoint has been verified. The
   * items therefore carry `origin: 'filter'`.
   */
  async searchVehicles(query: DiscoverySearchQuery, options: DiscoveryFetchOptions): Promise<DiscoverySearchSnapshot> {
    const snapshot = await this.fetchSnapshot(options);
    const feedUrl = String(options.config.feedUrl ?? '').trim();
    const normalized = normalizeSearchQuery(query);
    const limit = Math.max(
      1,
      Math.min(query.limit ?? config.discovery.search.maxPerSource, config.discovery.search.maxPerSource)
    );
    const items = snapshot.candidates
      .filter((candidate) => candidateMatchesQuery(candidate, normalized))
      .slice(0, limit)
      .map((candidate) => candidateToSearchItem(candidate, 'filter', this.displayName));

    return {
      items,
      errors: snapshot.errors,
      httpRequests: snapshot.httpRequests,
      scanned: snapshot.candidates.length,
      pagesRead: feedUrl ? [feedUrl] : [],
      note: items.length ? null : 'No item in the feed matched this query.',
    };
  },

  /**
   * The feed is one document, so re-reading it and letting the engine match the
   * requested URLs is simpler and safer than trusting a client-sent record.
   */
  async fetchUrls(_urls: string[], options: DiscoveryFetchOptions): Promise<SourceSnapshot> {
    return this.fetchSnapshot(options);
  },
};

/** Follows a dot path to the feed's item array, or finds the first plausible one. */
function selectItems(root: unknown, itemsPath: string): Record<string, unknown>[] {
  if (itemsPath) {
    let cursor: unknown = root;
    for (const segment of itemsPath.split('.').filter(Boolean)) {
      if (cursor && typeof cursor === 'object') cursor = (cursor as Record<string, unknown>)[segment];
      else return [];
    }
    if (Array.isArray(cursor)) return cursor.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
    return [];
  }

  if (Array.isArray(root)) {
    return root.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  }

  // No path given: walk the document for vehicle-looking objects.
  return findVehicleObjects(root, 500);
}

function itemUrl(item: Record<string, unknown>, fallback: string): string {
  for (const key of ['url', 'detailUrl', 'link', 'webUrl', 'productUrl', 'href']) {
    const value = item[key];
    if (typeof value === 'string' && value.trim()) {
      try {
        return new URL(value, fallback).toString();
      } catch {
        return value;
      }
    }
  }
  return fallback;
}

function feedItemId(item: Record<string, unknown>): string | null {
  for (const key of ['id', 'sku', 'productId', 'listingId', 'externalId', 'stockId', 'vin', 'VIN']) {
    const value = item[key];
    if (value !== null && value !== undefined && String(value).trim()) return String(value).trim();
  }
  return null;
}
