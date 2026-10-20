/**
 * Normalized vehicle-discovery domain model.
 *
 * Everything a source adapter emits is expressed in these terms, so the import
 * engine, duplicate detector and admin API never depend on a particular
 * website's field names or language.
 *
 * The guiding rule across this file: **absent is null**. No field has a
 * placeholder default, because a default is a specification nobody published.
 */

/** Powertrain classes, as the classifier reports them. */
export type PowertrainType = 'BEV' | 'PHEV' | 'HEV' | 'FCEV' | 'ICE' | 'HYBRID' | 'UNKNOWN';

/**
 * What we can honestly say about where a vehicle is.
 *
 * A listing on a Chinese export marketplace is `export_listing` regardless of
 * how Rwanda-flavoured the copy is; only evidence that a unit is physically in
 * Rwanda earns `available_in_rwanda`.
 */
export type AvailabilityStatus =
  | 'available_in_rwanda'
  | 'export_listing'
  | 'in_transit'
  | 'sold'
  | 'availability_unknown';

export type ReviewStatus =
  | 'DISCOVERED'
  | 'PENDING_REVIEW'
  | 'VERIFIED'
  | 'PRICED'
  | 'APPROVED'
  | 'PUBLISHED'
  | 'REJECTED'
  | 'ARCHIVED'
  | 'NEEDS_DATA'
  | 'POSSIBLE_DUPLICATE'
  | 'SOURCE_UNAVAILABLE';

export type VerificationStatus = 'unverified' | 'partially_verified' | 'verified';

export type SourceKind = 'marketplace' | 'manufacturer' | 'dealer' | 'directory' | 'manual';

export type SourceTier = 'primary' | 'tier1' | 'tier2' | 'tier3' | 'tier4' | 'candidate';

/** How a source may be accessed. Never widened without a real access test. */
export type AccessMode =
  | 'official-api'
  | 'authorized-feed'
  | 'public-structured'
  | 'manual-url'
  | 'requires-authorization'
  | 'blocked';

/**
 * A vehicle exactly as the source described it, before any normalization into
 * our own model. Kept alongside the normalized record for auditability, so an
 * administrator reviewing a draft can always see the original claim.
 */
export interface RawVehicle {
  sourceKey: string;
  sourceUrl: string;
  externalId?: string | null;
  sourceTitle?: string | null;
  sourceText?: string | null;
  raw?: unknown;
}

/** The adapter-facing normalized candidate. */
export interface DiscoveredCandidate {
  make: string | null;
  model: string | null;
  variant: string | null;
  modelYear: number | null;
  vin?: string | null;

  powertrainType: PowertrainType;
  vehicleCondition?: 'new' | 'used' | null;
  bodyStyle?: string | null;
  vehicleType?: string | null;
  drivetrain?: string | null;
  transmission?: string | null;

  mileageKm?: number | null;
  batteryCapacityKwh?: number | null;
  electricRangeKm?: number | null;
  motorPowerKw?: number | null;
  chargingSpecifications?: string | null;
  exteriorColor?: string | null;
  interiorColor?: string | null;
  seatCount?: number | null;

  /** What the source published, in its own currency. Never converted silently. */
  sourcePrice: number | null;
  sourceCurrency: string | null;

  availabilityStatus: AvailabilityStatus;

  images: string[];
  imageAttribution?: string | null;

  sourceKey: string;
  sourceName: string;
  sourceUrl: string;
  externalId?: string | null;
  sourceTitle?: string | null;
  sourceText?: string | null;

  /** The language the source text was written in ('zh', 'en', 'mixed', 'unknown'). */
  sourceLanguage?: string | null;
}

/** A failure recorded without aborting the rest of the run. */
export interface SourceError {
  stage: 'fetch' | 'robots' | 'parse' | 'normalize' | 'rate-limit' | 'blocked' | 'config';
  message: string;
  sourceUrl?: string | null;
  detail?: string | null;
  /** True when we deliberately did not fetch (robots, access policy, SSRF guard). */
  blocked?: boolean;
}

export interface SourceSnapshot {
  candidates: DiscoveredCandidate[];
  errors: SourceError[];
  httpRequests: number;
  /** Listings the adapter looked at but declined to emit (filtered, incomplete). */
  skipped: number;
  /** Set when the source was reachable but produced nothing new. */
  note?: string | null;
}

export interface DiscoverySourceAdapter {
  /** Stable identifier, stored on every record this adapter produces. */
  readonly key: string;
  readonly displayName: string;
  readonly kind: SourceKind;
  readonly tier: SourceTier;
  readonly baseUrl: string;
  readonly language: string;
  readonly country: string | null;
  readonly accessMode: AccessMode;
  readonly robotsPolicy: 'respect' | 'manual-only';

  /** Whether this adapter can actually run today. Never claims access it lacks. */
  isConfigured(): boolean;

  /** Honest, admin-facing description of access — shown verbatim in the UI. */
  readonly accessNote: string;

  /** Terms/licensing note for stored images and text. */
  readonly licenseNote: string | null;

  /** Optional per-adapter knobs persisted in `discovery_sources.config_json`. */
  readonly capabilities?: Record<string, string | number | boolean>;

  /**
   * One discovery pass. Must never throw for an expected failure: report it in
   * `errors` so a broken source cannot take down the whole run.
   */
  fetchSnapshot(options: DiscoveryFetchOptions): Promise<SourceSnapshot>;

  /**
   * Whether, and how, this source can answer a keyword search.
   *
   * Absent means `none`: a source must not gain a "search" label just by being
   * registered. `live` additionally requires `verifiedOn`/`verificationNote`
   * evidence from a real request, so the UI never claims live search on the
   * strength of configuration alone.
   */
  readonly search?: SearchCapability;

  /**
   * Optional keyword search over the source. Absent when the source declares
   * `search.mode === 'none'`. A live implementation reads a query URL; a filter
   * implementation reads the source's configured pages and filters them.
   */
  searchVehicles?(query: DiscoverySearchQuery, options: DiscoveryFetchOptions): Promise<DiscoverySearchSnapshot>;

  /**
   * Reads specific listing URLs an administrator chose from search results.
   * The server re-fetches these; a client-supplied record is never trusted.
   * Absent on adapters that cannot fetch an arbitrary configured URL.
   */
  fetchUrls?(urls: string[], options: DiscoveryFetchOptions): Promise<SourceSnapshot>;
}

export interface DiscoveryFetchOptions {
  /** Last successful run's timestamp, for incremental discovery. */
  since: string | null;
  /** Hard cap on candidates for this run. */
  maxRecords: number;
  /** Hard cap on pages fetched for this run. */
  maxPages: number;
  /** Source-specific settings from `discovery_sources.config_json`. */
  config: Record<string, unknown>;
  /** Counts HTTP requests so the run can report load. */
  counter: { count: number };
}

/** Summary returned to the admin API after a run. */
export interface DiscoveryOutcome {
  sourceKey: string;
  status: 'success' | 'partial' | 'failed' | 'skipped';
  found: number;
  imported: number;
  updated: number;
  unchanged: number;
  duplicates: number;
  skippedIneligible: number;
  skippedInvalid: number;
  imagesDownloaded: number;
  httpRequests: number;
  robotsDisallowed: number;
  error: string | null;
  note?: string | null;
  startedAt: string;
  finishedAt: string;
}

/* ------------------------------------------------------------------ */
/* Search & import                                                     */
/* ------------------------------------------------------------------ */

/**
 * How a source answers a search.
 *
 *  - `live`   — a real query was sent to the source and returned listings.
 *  - `filter` — the source's already-configured pages are read and filtered.
 *  - `none`   — the source cannot be searched at all.
 *
 * The distinction is never blurred in the UI: a filtered result is a fact about
 * the pages we were allowed to read, not a fact about the whole site.
 */
export type SearchMode = 'live' | 'filter' | 'none';

export interface SearchCapability {
  mode: SearchMode;
  /** Set only for `live`: the date a real query was verified. */
  verifiedOn: string | null;
  /** The evidence behind `live`, or the honest reason a source is not searchable. */
  verificationNote: string | null;
}

export interface DiscoverySearchQuery {
  /** Free-text keyword. Empty means "everything on the configured pages". */
  q: string;
  make?: string | null;
  model?: string | null;
  yearFrom?: number | null;
  yearTo?: number | null;
  /** Powertrain classes to keep; defaults to the configured catalog policy. */
  powertrains?: string[];
  /** Per-source cap on returned items. */
  limit?: number;
}

/**
 * One listing as shown in the search results.
 *
 * This is a *view*, not a stored record: nothing is written until the
 * administrator imports it, and only `sourceKey` + `sourceUrl` travel back to
 * the server (which re-fetches the URL to build the draft).
 */
export interface DiscoverySearchItem {
  sourceKey: string;
  sourceName: string;
  sourceUrl: string;
  title: string | null;
  make: string | null;
  model: string | null;
  variant: string | null;
  modelYear: number | null;
  powertrainType: PowertrainType;
  availability: AvailabilityStatus;
  vehicleCondition?: 'new' | 'used' | null;
  mileageKm?: number | null;
  batteryCapacityKwh?: number | null;
  electricRangeKm?: number | null;
  motorPowerKw?: number | null;
  sourcePrice: number | null;
  sourceCurrency: string | null;
  image: string | null;
  language: string | null;
  /** How this item was produced: a live query, or filtering configured pages. */
  origin: SearchMode;
  /** Set by the search service when this listing already exists as a draft. */
  alreadyImported?: boolean;
}

export interface DiscoverySearchSnapshot {
  items: DiscoverySearchItem[];
  errors: SourceError[];
  httpRequests: number;
  /** Pages or feed items examined, whether or not they yielded a listing. */
  scanned: number;
  /** Every page actually read, so a filtered result can show its provenance. */
  pagesRead: string[];
  note: string | null;
}
