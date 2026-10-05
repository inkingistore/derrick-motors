import { config } from '../../../config';
import { fetchJson } from '../http';
import {
  inferPowerType,
  isUsableStation,
  normalizeConnectorType,
  normalizeCoordinates,
  normalizeNumber,
  normalizeText,
} from '../normalize';
import type {
  AvailabilityStatus,
  ChargingProviderAdapter,
  NormalizedConnector,
  NormalizedEvse,
  NormalizedStation,
  ProviderSnapshot,
  SkippedStation,
} from '../types';

/**
 * Open Charge Map adapter.
 *
 * OCM is a community registry with a documented, free, self-service API. It is
 * crowd-sourced, so:
 *  - we request compact POIs but resolve ids through `/referencedata`, which
 *    keeps connector names and per-provider licences available for attribution;
 *  - availability is treated as `statusKnown` but NOT `statusLive`, because
 *    OCM reflects a community verification date rather than a live feed;
 *  - by default we only import records flagged as open data.
 */

interface RefItem {
  ID: number;
  Title: string;
  IsOperational?: boolean;
  License?: string;
  LicenseURL?: string;
  WebsiteURL?: string;
  IsApprovedImport?: boolean;
}

interface ReferenceData {
  loadedAt: number;
  connectionTypes: Map<number, string>;
  currentTypes: Map<number, string>;
  statusTypes: Map<number, RefItem>;
  usageTypes: Map<number, string>;
  operators: Map<number, string>;
  dataProviders: Map<number, RefItem>;
}

const REF_TTL_MS = 24 * 60 * 60 * 1000;
let refCache: ReferenceData | null = null;

/** Test seam: drops the cached reference ids so a new fixture can be used. */
export function __clearReferenceCache(): void {
  refCache = null;
}

function pickGroup(payload: unknown, name: string): RefItem[] {
  if (!Array.isArray(payload)) return [];
  const group = payload.find(
    (entry): entry is { Name: string; Items: RefItem[] } =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as { Name?: string }).Name?.toLowerCase() === name.toLowerCase() &&
      Array.isArray((entry as { Items?: unknown }).Items)
  );
  return group?.Items ?? [];
}

async function loadReferenceData(counter: { count: number }): Promise<ReferenceData> {
  if (refCache && Date.now() - refCache.loadedAt < REF_TTL_MS) return refCache;

  const payload = await fetchJson(
    `${config.charging.openchargemap.baseUrl}/referencedata`,
    { headers: { 'X-API-Key': config.charging.openchargemap.apiKey } },
    counter
  );

  const toMap = (items: RefItem[]) =>
    new Map(items.map((item) => [Number(item.ID), item.Title]));

  refCache = {
    loadedAt: Date.now(),
    connectionTypes: toMap(pickGroup(payload, 'ConnectionTypes')),
    currentTypes: toMap(pickGroup(payload, 'CurrentTypes')),
    statusTypes: new Map(
      pickGroup(payload, 'StatusTypes').map((item) => [Number(item.ID), item])
    ),
    usageTypes: toMap(pickGroup(payload, 'UsageTypes')),
    operators: toMap(pickGroup(payload, 'Operators')),
    dataProviders: new Map(
      pickGroup(payload, 'DataProviders').map((item) => [Number(item.ID), item])
    ),
  };
  return refCache;
}

function statusFromRef(
  statusTypeId: unknown,
  refs: ReferenceData
): { status: AvailabilityStatus; known: boolean } {
  const id = normalizeNumber(statusTypeId);
  if (id === null) return { status: 'UNKNOWN', known: false };
  const item = refs.statusTypes.get(id);
  if (!item) return { status: 'UNKNOWN', known: false };

  const title = (item.Title || '').toLowerCase();
  if (title.includes('not operational') || item.IsOperational === false) {
    return { status: 'OUT_OF_ORDER', known: true };
  }
  if (title.includes('planned') || title.includes('under construction')) {
    return { status: 'PLANNED', known: true };
  }
  if (item.IsOperational === true || title.includes('operational')) {
    return { status: 'AVAILABLE', known: true };
  }
  return { status: 'UNKNOWN', known: false };
}

function accessTypeFromRef(usageTypeId: unknown, refs: ReferenceData): string | null {
  const id = normalizeNumber(usageTypeId);
  if (id === null) return null;
  const title = refs.usageTypes.get(id);
  if (!title) return null;
  const lower = title.toLowerCase();
  if (lower.includes('public')) return 'public';
  if (lower.includes('restricted') || lower.includes('customers')) return 'restricted';
  if (lower.includes('private')) return 'private';
  return lower;
}

interface OcmConnection {
  ID?: number;
  ConnectionTypeID?: number;
  StatusTypeID?: number;
  CurrentTypeID?: number;
  Amps?: number;
  Voltage?: number;
  PowerKW?: number;
  Quantity?: number;
}

interface OcmAddress {
  Title?: string;
  AddressLine1?: string;
  AddressLine2?: string;
  Town?: string;
  StateOrProvince?: string;
  Postcode?: string;
  Latitude?: number;
  Longitude?: number;
}

interface OcmPoi {
  ID?: number;
  UUID?: string;
  DataProviderId?: number;
  OperatorId?: number;
  UsageTypeId?: number;
  StatusTypeId?: number;
  AddressInfo?: OcmAddress;
  Connections?: OcmConnection[];
  NumberOfPoints?: number;
  DateLastVerified?: string;
  DateLastModified?: string;
  GeneralComments?: string;
}

export const openChargeMapAdapter: ChargingProviderAdapter = {
  key: 'openchargemap',
  displayName: 'Open Charge Map',
  kind: 'rest',

  accessNote:
    'Free public API. Create a key at openchargemap.org: My profile > My apps > Register An Application, then set CHARGING_OCM_API_KEY. Data is community-sourced and carries per-provider licences, so attribution is stored with every record.',

  capabilities: {
    catalog: true,
    liveStatus: false,
    tariffs: false,
    incremental: true,
    incrementalField: 'modifiedsince',
  },

  isConfigured(): boolean {
    return config.charging.openchargemap.apiKey.length > 0;
  },

  async fetchSnapshot(since: string | null): Promise<ProviderSnapshot> {
    const ocm = config.charging.openchargemap;
    const counter = { count: 0 };
    const refs = await loadReferenceData(counter);

    const payload = await fetchJson(
      `${ocm.baseUrl}/poi`,
      {
        headers: { 'X-API-Key': ocm.apiKey },
        query: {
          output: 'json',
          countrycode: ocm.countryCode,
          maxresults: Math.min(ocm.maxResults, config.charging.maxRecordsPerRun),
          compact: true,
          verbose: false,
          // Only import data the contributor licensed for open reuse.
          opendata: ocm.openDataOnly,
          modifiedsince: since ?? undefined,
          client: 'derickMotors',
        },
      },
      counter
    );

    const pois = Array.isArray(payload) ? (payload as OcmPoi[]) : [];
    const stations: NormalizedStation[] = [];
    const skipped: SkippedStation[] = [];

    for (const poi of pois) {
      const externalId = poi.ID != null ? String(poi.ID) : null;
      const address = poi.AddressInfo ?? {};
      const { latitude, longitude } = normalizeCoordinates(
        address.Latitude,
        address.Longitude
      );

      const provider = poi.DataProviderId
        ? refs.dataProviders.get(Number(poi.DataProviderId))
        : undefined;
      const operatorName =
        (poi.OperatorId ? refs.operators.get(Number(poi.OperatorId)) : null) ??
        provider?.Title ??
        null;

      const siteStatus = statusFromRef(poi.StatusTypeId, refs);
      const verifiedAt = normalizeText(poi.DateLastVerified);
      const lastUpdated =
        verifiedAt ?? normalizeText(poi.DateLastModified) ?? null;

      const connectors: NormalizedConnector[] = [];
      for (const connection of poi.Connections ?? []) {
        const connectionTitle = connection.ConnectionTypeID
          ? refs.connectionTypes.get(Number(connection.ConnectionTypeID))
          : undefined;
        const connectorType = normalizeConnectorType(
          connectionTitle ?? connection.ConnectionTypeID
        );
        const powerType = inferPowerType(
          connection.CurrentTypeID
            ? refs.currentTypes.get(Number(connection.CurrentTypeID))
            : undefined,
          connectorType
        );
        const connectionStatus = statusFromRef(connection.StatusTypeID, refs);

        connectors.push({
          externalId: connection.ID != null ? String(connection.ID) : null,
          evseExternalId: null,
          connectorType,
          format: connectionTitle ?? null,
          powerType,
          maxPowerKw: normalizeNumber(connection.PowerKW),
          nominalVoltageV: normalizeNumber(connection.Voltage),
          nominalCurrentA: normalizeNumber(connection.Amps),
          quantity: Math.max(1, Math.round(normalizeNumber(connection.Quantity) ?? 1)),
          status: connectionStatus.known
            ? connectionStatus.status
            : siteStatus.status,
          statusKnown: connectionStatus.known || siteStatus.known,
          statusUpdatedAt: lastUpdated,
          tariffIds: [],
        });
      }

      const evses: NormalizedEvse[] = connectors.length
        ? [
            {
              externalId: null,
              name: null,
              status: siteStatus.status,
              statusKnown: siteStatus.known,
              statusUpdatedAt: lastUpdated,
              connectors,
            },
          ]
        : [];

      const station: NormalizedStation = {
        providerKey: openChargeMapAdapter.key,
        externalId,
        name: normalizeText(address.Title) ?? operatorName,
        operator: normalizeText(operatorName),
        address:
          [normalizeText(address.AddressLine1), normalizeText(address.AddressLine2)]
            .filter(Boolean)
            .join(', ') || null,
        city: normalizeText(address.Town),
        country: ocm.countryCode.toUpperCase(),
        postalCode: normalizeText(address.Postcode),
        latitude,
        longitude,
        geoAccuracyM: null,
        accessType: accessTypeFromRef(poi.UsageTypeId, refs),
        reservations: false,
        openingHours: null,
        evses,
        tariffs: [],
        status: siteStatus.status,
        statusKnown: siteStatus.known,
        // OCM status is a community verification, not a live feed.
        statusLive: false,
        statusUpdatedAt: lastUpdated,
        lastUpdated,
        sourceUrl: externalId
          ? `https://openchargemap.org/site/poi/details/${externalId}`
          : 'https://openchargemap.org',
        sourceLicense: provider?.License ?? null,
        sourceAttribution: provider?.Title ?? null,
        raw: poi,
      };

      if (!isUsableStation(station)) {
        skipped.push({
          providerKey: station.providerKey,
          reason: 'no identifier and no usable name/coordinates',
          externalId,
        });
        continue;
      }

      stations.push(station);
    }

    return { stations, skipped, httpRequests: counter.count };
  },
};
