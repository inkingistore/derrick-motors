import 'dotenv/config';

/**
 * The canonical public origin.
 *
 * Every sitemap entry, canonical tag and `og:url` uses this host. The apex
 * (`derrickmotors.rw`) 308-redirects to `www.derrickmotors.rw`, so pointing at
 * the apex would make every indexed URL a redirect. Override with `SITE_URL`
 * for a preview deployment if needed; trailing slashes are stripped so joining
 * a path is always `SITE_URL + path`.
 */
const SITE_URL = (process.env.SITE_URL || 'https://www.derrickmotors.rw').trim().replace(/\/+$/, '');

export const config = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  siteUrl: SITE_URL,
  adminPassword: (process.env.ADMIN_PASSWORD || '').trim(),
  // Email bound to the Managing Director owner login. The unified login sends
  // this email together with the ADMIN_PASSWORD; it never creates an account.
  // On Vercel, default to the registered Managing Director email until
  // OWNER_EMAIL is set in the project's dashboard environment variables.
  ownerEmail: (process.env.OWNER_EMAIL || (process.env.VERCEL ? 'dericmuhirwa@gmail.com' : '')).trim().toLowerCase(),
  sessionSecret: process.env.SESSION_SECRET || 'derick-motors-dev-secret',
  // OpenAI-only AI provider. Gemini has been removed from active use.
  aiProvider: 'openai' as const,
  aiModel: (process.env.AI_MODEL || process.env.OPENAI_MODEL || 'gpt-4o').trim() || 'gpt-4o',
  sessionTtl: 30 * 24 * 60 * 60 * 1000,
  auth: {
    loginMaxAttempts: Number(process.env.LOGIN_MAX_ATTEMPTS || 10),
    loginWindowMs: 15 * 60 * 1000,
  },
  /** Cross-origin sites allowed to call the API with credentials. Empty = same-origin only. */
  corsOrigins: (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  upload: {
    maxSize: 5 * 1024 * 1024,
    allowedExtensions: ['.jpg', '.jpeg', '.png', '.webp'],
  },

  /**
   * EV charging data integration.
   *
   * All provider credentials are server-side only. Nothing in this object is
   * ever serialised to the browser; the public API returns normalized station
   * data without provider keys or endpoints.
   */
  charging: {
    /**
     * Master switch for **all** automatic charging work — the in-process
     * scheduler and the Vercel cron. Read live from the environment so a test
     * (or a long-lived process) sees a change without reloading this module.
     */
    get enabled(): boolean {
      return (process.env.CHARGING_ENABLED || 'false').toLowerCase() === 'true';
    },
    /** Full catalog refresh (locations, EVSEs, connectors, tariffs). */
    syncIntervalMin: Number(process.env.CHARGING_SYNC_INTERVAL_MIN || 360),
    /** Live availability refresh, only used by providers that expose status. */
    statusIntervalMin: Number(process.env.CHARGING_STATUS_INTERVAL_MIN || 15),
    /** Delay before the first automatic run so boot is not competing with sync. */
    initialDelaySec: Number(process.env.CHARGING_SYNC_INITIAL_DELAY_SEC || 45),
    requestTimeoutMs: Number(process.env.CHARGING_HTTP_TIMEOUT_MS || 15000),
    maxRetries: Number(process.env.CHARGING_MAX_RETRIES || 3),
    retryBaseMs: Number(process.env.CHARGING_RETRY_BASE_MS || 800),
    /** Cap on rows pulled per provider run, to stay inside fair-use limits. */
    maxRecordsPerRun: Number(process.env.CHARGING_MAX_RECORDS || 2000),
    userAgent:
      process.env.CHARGING_USER_AGENT ||
      'DerrickMotors-ChargingSync/1.0 (+https://www.derrickmotors.rw)',

    ocpi: {
      baseUrl: (process.env.CHARGING_OCPI_BASE_URL || '').trim(),
      /** CPO token endpoint used for the OCPI credentials handshake. */
      tokenUrl: (process.env.CHARGING_OCPI_TOKEN_URL || '').trim(),
      /** OCPI AuthorizationToken header value (the CPO's token for us). */
      authorizationToken: (process.env.CHARGING_OCPI_AUTHORIZATION_TOKEN || '').trim(),
      partyId: (process.env.CHARGING_OCPI_PARTY_ID || '').trim(),
      partyCountryCode: (process.env.CHARGING_OCPI_COUNTRY_CODE || 'RW').trim(),
      /** Modules we are willing to use if the provider advertises them. */
      modules: (
        process.env.CHARGING_OCPI_MODULES || 'locations,tariffs'
      )
        .split(',')
        .map((m) => m.trim())
        .filter(Boolean),
    },

    openchargemap: {
      apiKey: (process.env.CHARGING_OCM_API_KEY || '').trim(),
      baseUrl: (process.env.CHARGING_OCM_BASE_URL || 'https://api.openchargemap.io/v3').trim(),
      countryCode: (process.env.CHARGING_OCM_COUNTRY_CODE || 'RW').trim(),
      maxResults: Number(process.env.CHARGING_OCM_MAX_RESULTS || 200),
      /** When true only records explicitly licensed as open data are imported. */
      openDataOnly: (process.env.CHARGING_OCM_OPEN_DATA_ONLY || 'true').toLowerCase() === 'true',
    },

    /**
     * Map for the charging section.
     *
     * MAPBOX_TOKEN is a browser-facing public token, not a server secret: Mapbox
     * GL has to initialise in the page. Create one under Mapbox > Account >
     * Access tokens and restrict it to your own domains before deploying.
     * Leave it blank and the site simply shows the station list with no map.
     */
    map: {
      mapboxToken: (process.env.MAPBOX_TOKEN || '').trim(),
      mapboxStyle: (process.env.MAPBOX_STYLE || 'mapbox://styles/mapbox/dark-v11').trim(),
      /** Fallback centre (Kigali) used before any marker has been fitted. */
      centerLat: Number(process.env.MAPBOX_CENTER_LAT || -1.9441),
      centerLng: Number(process.env.MAPBOX_CENTER_LNG || 30.0619),
      defaultZoom: Number(process.env.MAPBOX_DEFAULT_ZOOM || 11),
    },
  },

  /**
   * Multi-source vehicle discovery (catalog import).
   *
   * Mirrors `charging` on purpose: same shape of scheduling, retry and
   * transport knobs, so operators configure the two subsystems the same way.
   *
   * Two rules this object exists to enforce:
   *  - Discovery may be automated; publication never is. Nothing here can
   *    publish a vehicle or set a retail price.
   *  - Nothing here is ever sent to the browser. Admin routes return source
   *    names and health, never these values.
   */
  discovery: {
    /** Master switch for the background discovery scheduler. */
    enabled: (process.env.DISCOVERY_ENABLED || 'false').toLowerCase() === 'true',
    /** Full discovery pass across every enabled source. */
    intervalMin: Number(process.env.DISCOVERY_INTERVAL_MIN || 1440),
    /** Delay before the first automatic run so boot is not competing with discovery. */
    initialDelaySec: Number(process.env.DISCOVERY_INITIAL_DELAY_SEC || 120),
    requestTimeoutMs: Number(process.env.DISCOVERY_HTTP_TIMEOUT_MS || 15000),
    maxRetries: Number(process.env.DISCOVERY_MAX_RETRIES || 3),
    retryBaseMs: Number(process.env.DISCOVERY_RETRY_BASE_MS || 800),
    /** Cap on candidates accepted per source per run, to stay inside fair-use limits. */
    maxRecordsPerRun: Number(process.env.DISCOVERY_MAX_RECORDS || 500),
    /** Pages fetched per source run. Separate from records: a listing page yields many. */
    maxPagesPerRun: Number(process.env.DISCOVERY_MAX_PAGES || 12),
    /** Per-host politeness gap between requests to the same domain, ms. */
    minRequestIntervalMs: Number(process.env.DISCOVERY_MIN_REQUEST_INTERVAL_MS || 2000),
    userAgent:
      process.env.DISCOVERY_USER_AGENT ||
      'DerrickMotors-DiscoveryBot/1.0 (+https://www.derrickmotors.rw; catalog-research)',

    /**
     * Which powertrain classes the primary catalog accepts.
     *
     * Default is BEV-only: hybrids, plug-in hybrids, petrol and diesel vehicles
     * are classified separately and never enter the catalog as fully electric.
     * The administrator may widen this later without a code change.
     */
    allowedPowertrains: (process.env.DISCOVERY_POWERTRAINS || 'BEV')
      .split(',')
      .map((p) => p.trim().toUpperCase())
      .filter((p) => p === 'BEV' || p === 'PHEV' || p === 'HEV' || p === 'FCEV' || p === 'ICE' || p === 'HYBRID'),

    /** Search terms and target models come from configuration, never hardcoded. */
    searchTerms: (process.env.DISCOVERY_SEARCH_TERMS || '')
      .split('|')
      .map((t) => t.trim())
      .filter(Boolean),
    targetModels: (process.env.DISCOVERY_TARGET_MODELS || '')
      .split('|')
      .map((t) => t.trim())
      .filter(Boolean),

    /**
     * Admin "Search & Import" budgets.
     *
     * Fixed by policy: a search looks at a handful of sources and returns a
     * readable page of results, and one import operation cannot become a bulk
     * ingest. A source is still governed by `maxPagesPerRun`, but a search reads
     * fewer pages than a scheduled run so an interactive request stays quick.
     * Ten is enough to read a listing index and follow its detail links; three
     * was not, because the first pages a listing page links to are its assets.
     */
    search: {
      /** Sources actually queried per search. */
      maxSources: Number(process.env.DISCOVERY_SEARCH_MAX_SOURCES || 8),
      /** Items returned to the browser per search. */
      maxResults: Number(process.env.DISCOVERY_SEARCH_MAX_RESULTS || 60),
      /** Items kept per source before the overall cap is applied. */
      maxPerSource: Number(process.env.DISCOVERY_SEARCH_MAX_PER_SOURCE || 30),
      /** Pages read per source during a search (filter mode). */
      maxPagesPerSource: Number(process.env.DISCOVERY_SEARCH_MAX_PAGES || 10),
      /** Vehicles per import operation. */
      maxImportBatch: Number(process.env.DISCOVERY_SEARCH_MAX_IMPORT || 25),
    },

    /**
     * Image import.
     *
     * Downloads stay off by default: a source's terms decide whether its images
     * may be republished, and that decision is per-source in the registry.
     */
    allowImageDownload: (process.env.DISCOVERY_ALLOW_IMAGE_DOWNLOAD || 'false').toLowerCase() === 'true',
    imageMaxBytes: Number(process.env.DISCOVERY_IMAGE_MAX_BYTES || 6 * 1024 * 1024),
    imageMaxCount: Number(process.env.DISCOVERY_IMAGE_MAX_COUNT || 12),

    /**
     * SSRF guard. Discovery only ever fetches URLs from the sources the
     * administrator has configured, plus their declared asset hosts. Private,
     * loopback and link-local targets are blocked (including after redirects).
     */
    allowPrivateHosts: (process.env.DISCOVERY_ALLOW_PRIVATE_HOSTS || 'false').toLowerCase() === 'true',
    /** Extra hosts permitted for image downloads (CDN hosts a source uses). */
    allowedImageHosts: (process.env.DISCOVERY_ALLOWED_IMAGE_HOSTS || '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  },
};
