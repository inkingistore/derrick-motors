/**
 * Normalized charging domain model.
 *
 * Everything a provider adapter emits is expressed in these terms, so the sync
 * engine and the API never depend on a specific network's field names.
 */

export type PowerType = 'AC' | 'DC' | 'UNKNOWN';

export type ConnectorType =
  | 'CCS2'
  | 'CCS1'
  | 'CHADEMO'
  | 'TYPE2'
  | 'TYPE1'
  | 'GB_T_AC'
  | 'GB_T_DC'
  | 'NACS'
  | 'UNKNOWN';

/** Status we are willing to publish. UNKNOWN means "provider told us nothing". */
export type AvailabilityStatus =
  | 'AVAILABLE'
  | 'CHARGING'
  | 'BUSY'
  | 'RESERVED'
  | 'LIMITED'
  | 'BLOCKED'
  | 'OUT_OF_ORDER'
  | 'PLANNED'
  | 'REMOVED'
  | 'UNAVAILABLE'
  | 'UNKNOWN';

export interface NormalizedConnector {
  externalId: string | null;
  evseExternalId: string | null;
  connectorType: ConnectorType;
  format: string | null;
  powerType: PowerType;
  maxPowerKw: number | null;
  nominalVoltageV: number | null;
  nominalCurrentA: number | null;
  /** How many physical sockets this row represents. Providers group these. */
  quantity: number;
  status: AvailabilityStatus;
  /** Distinguishes "no data" from "reported unknown". */
  statusKnown: boolean;
  statusUpdatedAt: string | null;
  tariffIds: string[];
}

export interface NormalizedEvse {
  externalId: string | null;
  name: string | null;
  status: AvailabilityStatus;
  statusKnown: boolean;
  statusUpdatedAt: string | null;
  connectors: NormalizedConnector[];
}

export interface NormalizedTariff {
  externalId: string | null;
  connectorExternalId: string | null;
  tariffType: string | null;
  currency: string | null;
  pricePerKwh: number | null;
  pricePerMinute: number | null;
  validFrom: string | null;
  validTo: string | null;
  minPrice: number | null;
  maxPrice: number | null;
  raw: unknown;
}

export interface NormalizedStation {
  providerKey: string;
  externalId: string | null;
  name: string | null;
  operator: string | null;
  address: string | null;
  city: string | null;
  country: string;
  postalCode: string | null;
  latitude: number | null;
  longitude: number | null;
  geoAccuracyM: number | null;
  accessType: string | null;
  reservations: boolean;
  openingHours: unknown;
  evses: NormalizedEvse[];
  tariffs: NormalizedTariff[];
  status: AvailabilityStatus;
  statusKnown: boolean;
  /**
   * True only when the provider exposes real-time availability. A crowd-checked
   * or last-verified flag is `statusKnown` but not `statusLive`, and the API
   * reports "Availability unavailable" for those.
   */
  statusLive: boolean;
  statusUpdatedAt: string | null;
  /** Provider's own timestamp for the record, when it supplies one. */
  lastUpdated: string | null;
  sourceUrl: string | null;
  sourceLicense: string | null;
  sourceAttribution: string | null;
  raw: unknown;
}

/** Rejected during normalization; counted in the sync run, never stored. */
export interface SkippedStation {
  providerKey: string;
  reason: string;
  externalId: string | null;
}

export interface ProviderSnapshot {
  stations: NormalizedStation[];
  skipped: SkippedStation[];
  httpRequests: number;
}

export interface ProviderStatusUpdate {
  externalStationId: string;
  externalEvseId: string | null;
  externalConnectorId: string | null;
  status: AvailabilityStatus;
  statusKnown: boolean;
  observedAt: string;
}

export type ProviderKind = 'ocpi' | 'rest' | 'static';

export interface ChargingProviderAdapter {
  /** Stable identifier, stored on every record. */
  readonly key: string;
  readonly displayName: string;
  readonly kind: ProviderKind;
  /** Whether server-side credentials are present. Never exposes the secret. */
  isConfigured(): boolean;
  /** How the operator obtains access, surfaced in the admin UI. */
  readonly accessNote: string;
  /** Catalog pull: locations, EVSEs, connectors, tariffs. */
  fetchSnapshot(since: string | null): Promise<ProviderSnapshot>;
  /** Optional live availability pull. Omitted when the provider has none. */
  fetchStatus?(): Promise<ProviderStatusUpdate[]>;
  /** Set when the provider cannot describe versions/modules (e.g. plain REST). */
  readonly capabilities?: Record<string, string | number | boolean>;
}

export interface SyncOutcome {
  providerKey: string;
  status: 'success' | 'partial' | 'failed' | 'skipped';
  imported: number;
  updated: number;
  unchanged: number;
  deactivated: number;
  duplicatesMerged: number;
  skippedInvalid: number;
  httpRequests: number;
  error: string | null;
  startedAt: string;
  finishedAt: string;
}

export interface StationFilter {
  city?: string;
  connectorType?: string;
  powerType?: PowerType;
  minPowerKw?: number;
  bbox?: { minLat: number; minLng: number; maxLat: number; maxLng: number };
  limit?: number;
}
