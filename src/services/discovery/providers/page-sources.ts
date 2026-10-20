import { config } from '../../../config';
import type {
  DiscoveryFetchOptions,
  DiscoverySearchQuery,
  DiscoverySearchSnapshot,
  DiscoverySourceAdapter,
  SearchCapability,
  SourceSnapshot,
} from '../types';
import {
  boolValue,
  buildSearchUrl,
  candidateMatchesQuery,
  candidateToSearchItem,
  configError,
  effectiveSearchMode,
  emptySnapshot,
  normalizeSearchQuery,
  pageBudget,
  readPages,
  stringList,
} from './shared';

/**
 * Page-reading adapters.
 *
 * A page adapter is: a configured list of URLs, a fetch-and-read pass, and an
 * honest access note. Sources that differ only in which URLs they are pointed
 * at share one implementation, so a new source is a configuration entry rather
 * than a new code path to review for compliance.
 */

interface PageSourceDefinition {
  key: string;
  displayName: string;
  kind: DiscoverySourceAdapter['kind'];
  tier: DiscoverySourceAdapter['tier'];
  baseUrl: string;
  language: string;
  country: string | null;
  accessMode: DiscoverySourceAdapter['accessMode'];
  /** Whether the adapter can run at all on this deployment. */
  runnable: boolean;
  accessNote: string;
  licenseNote: string | null;
  docsUrl?: string;
  capabilities?: Record<string, string | number | boolean>;
  /** Configuration keys that must be present before a run is attempted. */
  requiredConfig: string[];
  followLinks?: boolean;
  linkPattern?: RegExp;
  /** How, if at all, this source can be searched. */
  search: SearchCapability;
}

function makePageAdapter(def: PageSourceDefinition): DiscoverySourceAdapter {
  return {
    key: def.key,
    displayName: def.displayName,
    kind: def.kind,
    tier: def.tier,
    baseUrl: def.baseUrl,
    language: def.language,
    country: def.country,
    accessMode: def.accessMode,
    robotsPolicy: 'respect',
    capabilities: def.capabilities,
    search: def.search,
    licenseNote: def.licenseNote,
    accessNote: def.accessNote,

    isConfigured(): boolean {
      return def.runnable;
    },

    async fetchSnapshot(options: DiscoveryFetchOptions): Promise<SourceSnapshot> {
      if (!def.runnable) {
        return emptySnapshot(def.accessNote);
      }

      const urls = stringList(options.config.urls);
      if (!urls.length) {
        return configError(
          `No URLs configured. Add a list of ${def.requiredConfig.join(', ')} to this source's configuration.`
        );
      }

      const linkPattern = def.linkPattern
        ? new RegExp(String(options.config.linkPattern ?? def.linkPattern.source), 'i')
        : undefined;

      const explicitFollow = options.config.followLinks;
      const followLinks =
        explicitFollow === undefined
          ? !!def.followLinks
          : boolValue(explicitFollow, !!def.followLinks) && !!linkPattern;

      const result = await readPages({
        sourceKey: def.key,
        sourceName: def.displayName,
        urls: urls.slice(0, pageBudget(options.config)),
        options,
        followLinks,
        linkPattern,
      });

      return {
        candidates: result.candidates,
        errors: result.errors,
        httpRequests: result.httpRequests,
        skipped: result.skipped,
        note: result.candidates.length ? null : 'No vehicle data found on the configured pages.',
      };
    },

    /**
     * Keyword search.
     *
     * Two honest modes, decided by `effectiveSearchMode`:
     *  - live   — one query URL built from `searchUrlTemplate`;
     *  - filter — the source's configured pages are read, then filtered here.
     * The item's origin records which happened, so the UI can say so.
     */
    async searchVehicles(query: DiscoverySearchQuery, options: DiscoveryFetchOptions): Promise<DiscoverySearchSnapshot> {
      if (!def.runnable) {
        return { items: [], errors: [], httpRequests: 0, scanned: 0, pagesRead: [], note: def.accessNote };
      }

      const mode = effectiveSearchMode(def.search, options.config);
      if (mode === 'none') {
        return {
          items: [],
          errors: [],
          httpRequests: 0,
          scanned: 0,
          pagesRead: [],
          note: def.search?.verificationNote ?? 'This source is not searchable.',
        };
      }

      const urls =
        mode === 'live'
          ? [buildSearchUrl(String(options.config.searchUrlTemplate ?? ''), query.q)].filter((u): u is string => !!u)
          : stringList(options.config.urls);

      if (!urls.length) {
        return {
          items: [],
          errors: configError(`No ${def.requiredConfig.join(', ')} configured for this source.`).errors,
          httpRequests: 0,
          scanned: 0,
          pagesRead: [],
          note: 'Nothing configured to read.',
        };
      }

      const linkPattern = def.linkPattern
        ? new RegExp(String(options.config.linkPattern ?? def.linkPattern.source), 'i')
        : undefined;
      const followLinks = mode === 'filter' && def.followLinks === true && !!linkPattern;

      // A search reads far fewer pages than a scheduled run so an interactive
      // request stays quick and polite.
      const searchOptions: DiscoveryFetchOptions = {
        ...options,
        maxPages: Math.min(options.maxPages, config.discovery.search.maxPagesPerSource),
        maxRecords: Math.min(options.maxRecords, config.discovery.search.maxPerSource * 2),
      };

      const result = await readPages({
        sourceKey: def.key,
        sourceName: def.displayName,
        urls,
        options: searchOptions,
        followLinks,
        linkPattern,
      });

      const normalized = normalizeSearchQuery(query);
      const limit = Math.max(1, Math.min(query.limit ?? config.discovery.search.maxPerSource, config.discovery.search.maxPerSource));
      const items = result.candidates
        .filter((candidate) => candidateMatchesQuery(candidate, normalized))
        .slice(0, limit)
        .map((candidate) => candidateToSearchItem(candidate, mode, def.displayName));

      return {
        items,
        errors: result.errors,
        httpRequests: result.httpRequests,
        scanned: result.candidates.length,
        pagesRead: result.pagesRead,
        note: items.length ? null : 'No listing on the pages read matched this query.',
      };
    },

    /**
     * Re-reads the exact listing URLs an administrator picked. Follow-links is
     * off: these are detail pages, and one page is one vehicle.
     */
    async fetchUrls(urls: string[], options: DiscoveryFetchOptions): Promise<SourceSnapshot> {
      if (!def.runnable) return emptySnapshot(def.accessNote);
      const wanted = urls
        .map((u) => String(u ?? '').trim())
        .filter(Boolean)
        .slice(0, config.discovery.search.maxImportBatch);
      if (!wanted.length) return configError('No listing URLs supplied.');

      const result = await readPages({
        sourceKey: def.key,
        sourceName: def.displayName,
        urls: wanted,
        options: {
          ...options,
          maxPages: Math.max(options.maxPages, wanted.length),
          maxRecords: Math.max(options.maxRecords, wanted.length),
        },
        followLinks: false,
      });

      return {
        candidates: result.candidates,
        errors: result.errors,
        httpRequests: result.httpRequests,
        skipped: result.skipped,
        note: null,
      };
    },
  };
}

/** Verified against each site's own published policy on 2026-10-18. */
export const PAGE_SOURCES: DiscoverySourceAdapter[] = [
  makePageAdapter({
    key: 'manual-url',
    displayName: 'Manual URL (administrator-pasted)',
    kind: 'manual',
    tier: 'primary',
    baseUrl: '',
    language: 'unknown',
    country: null,
    accessMode: 'manual-url',
    runnable: true,
    requiredConfig: ['urls'],
    accessNote:
      'Administrator pastes specific vehicle-listing URLs. Each is fetched once, robots.txt is obeyed and private network targets are refused. ' +
      'Use this when you have permission to use a page; nothing is crawled automatically.',
    licenseNote: 'Import only pages you have the right to reuse, including their images.',
    capabilities: { perUrlFetch: true, automaticCrawl: false },
    search: {
      mode: 'none',
      verifiedOn: null,
      verificationNote: 'Not searchable: this source is for pasting specific listing URLs, not for browsing a site.',
    },
  }),

  makePageAdapter({
    key: 'manufacturer-jsonld',
    displayName: 'Manufacturer site (schema.org structured data)',
    kind: 'manufacturer',
    tier: 'tier1',
    baseUrl: '',
    language: 'en',
    country: null,
    accessMode: 'public-structured',
    runnable: true,
    requiredConfig: ['urls'],
    followLinks: false,
    accessNote:
      'Reads the schema.org Vehicle/Product JSON-LD and server-rendered page data that manufacturers publish for search engines. ' +
      'This is the most reliable automatic source. A manufacturer that publishes no structured data yields nothing rather than being guessed at.',
    licenseNote: 'Specifications are facts; images remain the manufacturer’s copyright and are only stored when image download is enabled for this source.',
    capabilities: { jsonLd: true, hydrationState: true, metaFallback: true, followLinks: true },
    search: {
      mode: 'filter',
      verifiedOn: null,
      verificationNote:
        'Filtering the manufacturer pages configured for this source. It is not a site-wide search and returns only listings those pages contain.',
    },
  }),

  makePageAdapter({
    key: 'rwanda-dealers',
    displayName: 'Rwandan dealer and marketplace pages',
    kind: 'dealer',
    tier: 'tier1',
    baseUrl: '',
    language: 'en',
    country: 'RW',
    accessMode: 'public-structured',
    runnable: true,
    requiredConfig: ['urls'],
    followLinks: true,
    linkPattern: /(car|vehicle|listing|inventory|stock|product|detail|auto)/i,
    accessNote:
      'Reads configured Rwandan dealer and marketplace listing pages, following same-host detail links bounded by the page budget. ' +
      'robots.txt is obeyed; a site that refuses automated access is recorded as blocked and not worked around.',
    licenseNote: 'Confirm each dealer permits reuse of listing text and images before importing.',
    capabilities: { followLinks: true, maxPagesConfigurable: true },
    search: {
      mode: 'filter',
      verifiedOn: null,
      verificationNote:
        'Filtering the dealer pages configured for this source (and the detail links they carry, within the page budget). It is not a site-wide search.',
    },
  }),

  makePageAdapter({
    key: 'autohome',
    displayName: 'Autohome (autohome.com.cn)',
    kind: 'marketplace',
    tier: 'tier1',
    baseUrl: 'https://www.autohome.com.cn',
    language: 'zh',
    country: 'CN',
    accessMode: 'public-structured',
    runnable: true,
    requiredConfig: ['urls'],
    followLinks: false,
    accessNote:
      'Verified 2026-10-18: robots.txt publishes only "Disallow: /chezhan" and "Disallow: /games", and ordinary pages are served as server-rendered HTML ' +
      'with Next.js page data. The adapter reads only public page markup, obeys robots.txt, and never bypasses anti-bot measures. ' +
      'Chinese-language extraction is implemented, but only enable this source if you have permission from Autohome; keep the request rate inside fair use.',
    licenseNote: 'Autohome content is their copyright. Enable only with permission; specifications alone are imported by default, images only if permitted.',
    capabilities: { language: 'zh', robotsChecked: true, antiBotBypass: false, verifiedOn: '2026-10-18' },
    search: {
      mode: 'none',
      verifiedOn: null,
      verificationNote:
        'Not searchable here: the site is not authorized/enabled on this deployment and no search request has been verified. Reading its pages is done through a normal run.',
    },
  }),

  makePageAdapter({
    key: 'dongchedi',
    displayName: 'Dongchedi (dongchedi.com) — not supported',
    kind: 'marketplace',
    tier: 'candidate',
    baseUrl: 'https://www.dongchedi.com',
    language: 'zh',
    country: 'CN',
    accessMode: 'blocked',
    runnable: false,
    requiredConfig: ['urls'],
    accessNote:
      'Verified 2026-10-18: robots.txt returns HTTP 200 with an empty body, and page requests such as /auto/series/1 also return HTTP 200 with a zero-length ' +
      'text/plain body to a compliant crawler, although the same pages render in a browser. The site therefore serves nothing to us. ' +
      'No integration is implemented: getting the data would require impersonating a browser or defeating an access control, which this project does not do. ' +
      'Recorded here so the administrator can see the finding instead of a silent failure.',
    licenseNote: null,
    capabilities: { supported: false, reason: 'no content served to non-browser clients', antiBotBypass: false, verifiedOn: '2026-10-18' },
    search: {
      mode: 'none',
      verifiedOn: null,
      verificationNote: 'Not searchable: this site serves no content to a compliant crawler, so nothing is read.',
    },
  }),

  makePageAdapter({
    key: 'alibaba',
    displayName: 'Alibaba (alibaba.com) — authorization required',
    kind: 'marketplace',
    tier: 'candidate',
    baseUrl: 'https://www.alibaba.com',
    language: 'en',
    country: 'CN',
    accessMode: 'requires-authorization',
    runnable: false,
    requiredConfig: ['urls'],
    accessNote:
      'Alibaba publishes an extensive robots.txt and its terms restrict automated collection regardless of it. ' +
      'The only supported route is an authorized feed or API under a partnership agreement; scraping is not implemented. ' +
      'Register a "partner-feed" source with the feed URL and token Alibaba provides instead.',
    licenseNote: 'Requires a written agreement with Alibaba.',
    capabilities: { supported: false, route: 'authorized feed only' },
    search: {
      mode: 'none',
      verifiedOn: null,
      verificationNote: 'Not searchable: no authorized API or feed is configured. Use the partner-feed source once a feed is provided.',
    },
  }),

  makePageAdapter({
    key: '1688',
    displayName: '1688 (1688.com) — authorization required',
    kind: 'marketplace',
    tier: 'candidate',
    baseUrl: 'https://www.1688.com',
    language: 'zh',
    country: 'CN',
    accessMode: 'requires-authorization',
    runnable: false,
    requiredConfig: ['urls'],
    accessNote:
      '1688 publishes path-level robots rules and its terms restrict automated collection. Authorization, not scraping, is the supported route. ' +
      'Use a "partner-feed" source with credentials issued to you.',
    licenseNote: 'Requires a written agreement with Alibaba Group.',
    capabilities: { supported: false, route: 'authorized feed only' },
    search: {
      mode: 'none',
      verifiedOn: null,
      verificationNote: 'Not searchable: no authorized API or feed is configured. Use the partner-feed source once a feed is provided.',
    },
  }),
];

/** Exposed so the admin UI can show the global page budget next to each source. */
export const PAGE_SOURCE_BUDGET = config.discovery.maxPagesPerRun;
