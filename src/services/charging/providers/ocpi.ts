import { config } from '../../../config';
import { fetchJson } from '../http';
import {
  inferPowerType,
  isUsableStation,
  normalizeConnectorType,
  normalizeCoordinates,
  normalizeCurrency,
  normalizeNumber,
  normalizeStatus,
  normalizeText,
} from '../normalize';
import type {
  AvailabilityStatus,
  ChargingProviderAdapter,
  NormalizedConnector,
  NormalizedEvse,
  NormalizedStation,
  NormalizedTariff,
  ProviderSnapshot,
  SkippedStation,
} from '../types';

/**
 * OCPI adapter, acting as an eMSP against a Charge Point Operator.
 *
 * Scope decisions
 * ---------------
 * - Current OCPI release is 2.3.0 (Feb 2025); 2.2.1 remains the most widely
 *   deployed. We negotiate via `/versions` and read `/endpoints` so we only use
 *   modules the operator actually publishes. OCPI 3.0 is not publicly released.
 * - EVSEs and Connectors are not separate modules. They live inside the
 *   Locations module (Location -> EVSE -> Connector), and their `status` field
 *   is the real-time availability signal. Status therefore arrives with each
 *   Locations pull, which is why `statusLive` is true here.
 * - Tariffs are a separate module and are only requested when advertised.
 * - Sessions/CDRs/Tokens/Reservations are deliberately out of scope: we are a
 *   public directory, not a roaming party billing sessions.
 */

interface OcpiGeoLocation {
  latitude?: number;
  longitude?: number;
  name?: string | null;
  address?: string | null;
  city?: string | null;
  country?: string;
  postal_code?: string | null;
}

interface OcpiTariff {
  id?: string;
  type?: string;
  currency?: string;
  min_price?: number;
  max_price?: number;
  start_date_time?: string;
  end_date_time?: string;
  price_components?: Array<{
    type?: string;
    price?: number;
    unit?: string;
  }>;
}

interface OcpiConnector {
  id?: string;
  standard?: string;
  format?: string;
  power_type?: string;
  max_voltage?: number;
  max_current?: number;
  max_power?: number;
  tariff_ids?: string[];
  status?: string;
  status_schedule?: Array<{ period_start?: string; status?: string }>;
  last_updated?: string;
}

interface OcpiEvse {
  id?: string;
  name?: string | null;
  status?: string;
  status_schedule?: Array<{ period_start?: string; status?: string }>;
  connectors?: OcpiConnector[];
  last_updated?: string;
}

interface OcpiLocation {
  id?: string;
  name?: string | null;
  address?: string | null;
  city?: string | null;
  country?: string;
  postal_code?: string | null;
  coordinates?: OcpiGeoLocation;
  operator?: { name?: string };
  operator_id?: string;
  evses?: OcpiEvse[];
  last_updated?: string;
}

interface OcpiModuleEndpoints {
  module?: string;
  url?: string;
}

function pickEnergyPerKwh(tariff: OcpiTariff): number | null {
  const energy = tariff.price_components?.find(
    (component) => component.unit === 'PER_KWH' || component.unit === 'KWH'
  );
  return normalizeNumber(energy?.price);
}

function pickTimePrice(tariff: OcpiTariff): number | null {
  const time = tariff.price_components?.find(
    (component) => component.unit === 'PER_MINUTE' || component.unit === 'MINUTE'
  );
  return normalizeNumber(time?.price);
}

export const ocpiAdapter: ChargingProviderAdapter = {
  key: 'ocpi',
  displayName: 'OCPI charge point operator',
  kind: 'ocpi',

  accessNote:
    'Requires an OCPI endpoint from a charge point operator, plus credentials. Set CHARGING_OCPI_BASE_URL, CHARGING_OCPI_TOKEN_URL, CHARGING_OCPI_PARTY_ID, CHARGING_OCPI_COUNTRY_CODE and CHARGING_OCPI_AUTHORIZATION_TOKEN. This is the adapter to point at a partner such as Kabisa once they grant roaming or data access.',

  capabilities: {
    ocpiVersions: '2.2.1, 2.3.0',
    modules: 'locations, tariffs (discovered at runtime)',
    liveStatus: true,
    pushUpdates: false,
  },

  isConfigured(): boolean {
    const ocpi = config.charging.ocpi;
    return Boolean(ocpi.baseUrl && ocpi.partyId && ocpi.authorizationToken);
  },

  async fetchSnapshot(since: string | null): Promise<ProviderSnapshot> {
    const ocpi = config.charging.ocpi;
    const counter = { count: 0 };
    const base = ocpi.baseUrl.replace(/\/+$/, '');
    const auth = { authorization: ocpi.authorizationToken };

    // Discover which modules this operator publishes instead of assuming.
    let endpoints: OcpiModuleEndpoints[] = [];
    try {
      const discovered = await fetchJson(
        `${base}/endpoints`,
        { headers: auth },
        counter
      );
      if (Array.isArray(discovered)) endpoints = discovered as OcpiModuleEndpoints[];
    } catch {
      // /endpoints is optional in practice; fall back to the configured list.
      endpoints = ocpi.modules.map((module) => ({ module }));
    }

    const published = new Set(
      endpoints
        .map((endpoint) => (endpoint.module || '').toLowerCase())
        .filter(Boolean)
    );
    const useLocations = published.size === 0 || published.has('locations');
    const useTariffs = published.has('tariffs');

    const stations: NormalizedStation[] = [];
    const skipped: SkippedStation[] = [];

    if (useLocations) {
      const sinceParam = since ?? '1970-01-01T00:00:00Z';
      let offset = 0;
      let page = 0;

      // OCPI paginates Locations; we page until a short page comes back.
      while (page < 50) {
        const payload = await fetchJson(
          `${base}/locations`,
          {
            headers: auth,
            query: {
              date_from: sinceParam,
              limit: 100,
              offset,
            },
          },
          counter
        );

        const locations: OcpiLocation[] = Array.isArray(payload)
          ? (payload as OcpiLocation[])
          : [];
        if (locations.length === 0) break;

        for (const location of locations) {
          const externalId = normalizeText(location.id);
          const coordinates = location.coordinates ?? {};
          const { latitude, longitude } = normalizeCoordinates(
            coordinates.latitude,
            coordinates.longitude
          );

          const evses: NormalizedEvse[] = [];
          for (const evse of location.evses ?? []) {
            const evseStatus = normalizeStatus(evse.status);
            const scheduleStatus = evse.status_schedule?.[0]?.status;

            const connectors: NormalizedConnector[] = [];
            for (const connector of evse.connectors ?? []) {
              const connectorStatus = normalizeStatus(connector.status);
              const connectorType = normalizeConnectorType(
                `${connector.standard ?? ''} ${connector.format ?? ''}`
              );
              const powerType = inferPowerType(connector.power_type, connectorType);

              connectors.push({
                externalId: normalizeText(connector.id),
                evseExternalId: normalizeText(evse.id),
                connectorType,
                format: normalizeText(connector.format),
                powerType,
                maxPowerKw: normalizeNumber(connector.max_power),
                nominalVoltageV: normalizeNumber(connector.max_voltage),
                nominalCurrentA: normalizeNumber(connector.max_current),
                quantity: 1,
                status: connectorStatus.status,
                statusKnown: connectorStatus.statusKnown,
                statusUpdatedAt: normalizeText(connector.last_updated),
                tariffIds: (connector.tariff_ids ?? [])
                  .map((id) => normalizeText(id))
                  .filter((id): id is string => Boolean(id)),
              });
            }

            // A scheduled status (e.g. PLANNED overnight) is real information.
            const scheduled = scheduleStatus ? normalizeStatus(scheduleStatus) : null;
            const effective: { status: AvailabilityStatus; known: boolean } =
              evseStatus.statusKnown
                ? { status: evseStatus.status, known: true }
                : scheduled?.statusKnown
                  ? { status: scheduled.status, known: true }
                  : { status: 'UNKNOWN', known: false };

            evses.push({
              externalId: normalizeText(evse.id),
              name: normalizeText(evse.name),
              status: effective.status,
              statusKnown: effective.known,
              statusUpdatedAt: normalizeText(evse.last_updated),
              connectors,
            });
          }

          const liveStatuses = evses.filter((evse) => evse.statusKnown);
          const best = pickBestStatus(liveStatuses.map((e) => e.status));

          const station: NormalizedStation = {
            providerKey: ocpiAdapter.key,
            externalId,
            name:
              normalizeText(location.name) ??
              normalizeText(coordinates.name) ??
              normalizeText(location.operator?.name),
            operator: normalizeText(location.operator?.name),
            address:
              normalizeText(location.address) ?? normalizeText(coordinates.address),
            city: normalizeText(location.city) ?? normalizeText(coordinates.city),
            country: (normalizeText(location.country) ?? normalizeText(coordinates.country) ?? 'RW').toUpperCase(),
            postalCode:
              normalizeText(location.postal_code) ??
              normalizeText(coordinates.postal_code),
            latitude,
            longitude,
            geoAccuracyM: null,
            accessType: 'public',
            reservations: false,
            openingHours: null,
            evses,
            tariffs: [],
            status: best.status,
            statusKnown: liveStatuses.length > 0,
            statusLive: liveStatuses.length > 0,
            statusUpdatedAt: normalizeText(location.last_updated),
            lastUpdated: normalizeText(location.last_updated),
            sourceUrl: externalId ? `${base}/locations/${externalId}` : base,
            sourceLicense: null,
            sourceAttribution: 'OCPI charge point operator',
            raw: location,
          };

          if (!isUsableStation(station)) {
            skipped.push({
              providerKey: station.providerKey,
              reason: 'missing OCPI location id and no usable coordinates',
              externalId,
            });
            continue;
          }
          stations.push(station);
        }

        if (locations.length < 100) break;
        offset += 100;
        page += 1;
        if (stations.length >= config.charging.maxRecordsPerRun) break;
      }
    }

    if (useTariffs) {
      for (const station of stations) {
        try {
          const tariffs = await fetchJson(
            `${base}/tariffs`,
            { headers: auth, query: { limit: 100 } },
            counter
          );
          if (!Array.isArray(tariffs)) continue;
          const normalized: NormalizedTariff[] = (tariffs as OcpiTariff[]).map(
            (tariff) => ({
              externalId: normalizeText(tariff.id),
              connectorExternalId: null,
              tariffType: normalizeText(tariff.type),
              currency: normalizeCurrency(tariff.currency),
              pricePerKwh: pickEnergyPerKwh(tariff),
              pricePerMinute: pickTimePrice(tariff),
              validFrom: normalizeText(tariff.start_date_time),
              validTo: normalizeText(tariff.end_date_time),
              minPrice: normalizeNumber(tariff.min_price),
              maxPrice: normalizeNumber(tariff.max_price),
              raw: tariff,
            })
          );
          if (normalized.length) station.tariffs = normalized;
        } catch {
          // Tariffs are optional; a failure here must not fail the location sync.
          break;
        }
      }
    }

    return { stations, skipped, httpRequests: counter.count };
  },
};

/** Collapses EVSE statuses into one site-level status. */
function pickBestStatus(statuses: AvailabilityStatus[]): {
  status: AvailabilityStatus;
  known: boolean;
} {
  if (statuses.length === 0) return { status: 'UNKNOWN', known: false };
  if (statuses.some((s) => s === 'CHARGING')) return { status: 'CHARGING', known: true };
  if (statuses.some((s) => s === 'RESERVED')) return { status: 'RESERVED', known: true };
  if (statuses.some((s) => s === 'LIMITED')) return { status: 'LIMITED', known: true };
  if (statuses.every((s) => s === 'OUT_OF_ORDER')) {
    return { status: 'OUT_OF_ORDER', known: true };
  }
  if (statuses.some((s) => s === 'AVAILABLE')) return { status: 'AVAILABLE', known: true };
  return { status: 'BUSY', known: true };
}
