import 'dotenv/config';

export const config = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  adminPassword: (process.env.ADMIN_PASSWORD || '').trim(),
  sessionSecret: process.env.SESSION_SECRET || 'derick-motors-dev-secret',
  aiProvider: (process.env.AI_PROVIDER || 'gemini').toLowerCase(),
  // Gemini's free tier allows only ~20 requests/day per model, so we walk down a
  // list of models (each with its own quota) instead of failing when one is spent.
  // gemini-2.5-flash-lite and gemini-2.0-flash are closed to new API keys.
  aiModels: (process.env.AI_MODELS ||
    'gemini-2.5-flash,gemini-flash-lite-latest,gemini-3.5-flash-lite')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean),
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
    /** Master switch for the background scheduler. */
    enabled: (process.env.CHARGING_ENABLED || 'false').toLowerCase() === 'true',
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
      'DerrickMotors-ChargingSync/1.0 (+https://derickmotors.rw)',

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
};
