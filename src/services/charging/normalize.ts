import type {
  AvailabilityStatus,
  ConnectorType,
  PowerType,
} from './types';

/**
 * Provider field-name normalization.
 *
 * Providers describe the same physical thing very differently. Everything that
 * crosses into the database passes through here so the API and UI only ever see
 * canonical values.
 */

const CONNECTOR_TYPE_ALIASES: Record<string, ConnectorType> = {
  // Combo / CCS
  CCS2: 'CCS2',
  'CCS 2': 'CCS2',
  CCS2_DC: 'CCS2',
  'EV CCS': 'CCS2',
  EVCCS: 'CCS2',
  EVSE2: 'CCS2',
  'DC COMBO': 'CCS2',
  COMBO: 'CCS2',
  CCS1: 'CCS1',
  'CCS 1': 'CCS1',
  // CHAdeMO
  CHADEMO: 'CHADEMO',
  // AC
  TYPE2: 'TYPE2',
  'TYPE 2': 'TYPE2',
  TYPE_2: 'TYPE2',
  IEC62196: 'TYPE2',
  MENNEKES: 'TYPE2',
  TYPE1: 'TYPE1',
  'TYPE 1': 'TYPE1',
  TYPE_1: 'TYPE1',
  J1772: 'TYPE1',
  IEC62196_T1: 'TYPE1',
  // China
  'GB/T': 'GB_T_DC',
  GBT: 'GB_T_DC',
  GB_T: 'GB_T_DC',
  'GB/T DC': 'GB_T_DC',
  GBT_DC: 'GB_T_DC',
  GBDC: 'GB_T_DC',
  'GB/T AC': 'GB_T_AC',
  GBT_AC: 'GB_T_AC',
  // North America
  NACS: 'NACS',
  TESLA: 'NACS',
  SAE_J3400: 'NACS',
};

const DC_TYPES = new Set<ConnectorType>(['CCS2', 'CCS1', 'CHADEMO', 'GB_T_DC']);

const STATUS_ALIASES: Record<string, AvailabilityStatus> = {
  AVAILABLE: 'AVAILABLE',
  FREE: 'AVAILABLE',
  OPERATIVE: 'AVAILABLE',
  CHARGING: 'CHARGING',
  BUSY: 'BUSY',
  OCCUPIED: 'BUSY',
  INUSE: 'BUSY',
  IN_USE: 'BUSY',
  RESERVED: 'RESERVED',
  LIMITED: 'LIMITED',
  BLOCKED: 'BLOCKED',
  OUTOFORDER: 'OUT_OF_ORDER',
  OUT_OF_ORDER: 'OUT_OF_ORDER',
  'OUT OF ORDER': 'OUT_OF_ORDER',
  INOPERATIVE: 'OUT_OF_ORDER',
  FAULTED: 'OUT_OF_ORDER',
  OFFLINE: 'OUT_OF_ORDER',
  PLANNED: 'PLANNED',
  REMOVED: 'REMOVED',
  UNAVAILABLE: 'UNAVAILABLE',
  UNKNOWN: 'UNKNOWN',
};

export function normalizeText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  return cleaned.length ? cleaned : null;
}

export function normalizeNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Maps any provider's connector label to a canonical type.
 *
 * "CCS2", "CCS", "EV CCS" and "DC Combo" all mean the same thing, so a driver
 * searching for CCS2 should not miss a station labelled "EV CCS".
 */
export function normalizeConnectorType(value: unknown): ConnectorType {
  const text = normalizeText(value);
  if (!text) return 'UNKNOWN';
  const upper = text.toUpperCase().replace(/[().]/g, ' ').replace(/\s+/g, ' ').trim();
  if (CONNECTOR_TYPE_ALIASES[upper]) return CONNECTOR_TYPE_ALIASES[upper];
  if (CONNECTOR_TYPE_ALIASES[text]) return CONNECTOR_TYPE_ALIASES[text];

  if (upper.includes('CHADEMO')) return 'CHADEMO';
  if (upper.includes('CCS')) return upper.includes('CCS1') || upper.includes('CCS 1') ? 'CCS1' : 'CCS2';

  // OCPI publishes IEC/GB standard enum values rather than marketing names.
  // Type 3 is the CCS combo plug, so IEC_62196_T3 is a CCS2 connector.
  const compact = upper.replace(/[_\-.\s]/g, '');
  if (compact.includes('T3COMBO')) return 'CCS2';
  if (compact.includes('T1COMBO')) return 'CCS1';
  if (compact.includes('IEC62196T3')) return 'CCS2';
  if (compact.includes('IEC62196T2')) return 'TYPE2';
  if (compact.includes('IEC62196T1')) return 'TYPE1';

  if (upper.includes('GB/T') || upper.includes('GBT')) {
    return upper.includes('AC') ? 'GB_T_AC' : 'GB_T_DC';
  }
  if (upper.includes('TYPE 2') || upper.includes('TYPE2') || upper.includes('TYPE_2')) return 'TYPE2';
  if (upper.includes('TYPE 1') || upper.includes('TYPE1') || upper.includes('TYPE_1')) return 'TYPE1';
  if (upper.includes('J1772')) return 'TYPE1';
  if (upper.includes('NACS') || upper.includes('TESLA')) return 'NACS';
  return 'UNKNOWN';
}

export function inferPowerType(
  explicit: unknown,
  connectorType: ConnectorType
): PowerType {
  const text = normalizeText(explicit)?.toUpperCase();
  if (text === 'AC' || text === 'ALTERNATING') return 'AC';
  if (text === 'DC' || text === 'DIRECT') return 'DC';
  if (DC_TYPES.has(connectorType)) return 'DC';
  if (connectorType === 'TYPE1' || connectorType === 'TYPE2' || connectorType === 'GB_T_AC') return 'AC';
  return 'UNKNOWN';
}

/**
 * Returns the canonical status plus whether the provider actually told us.
 * `statusKnown: false` means we must not render a live availability at all.
 */
export function normalizeStatus(value: unknown): {
  status: AvailabilityStatus;
  statusKnown: boolean;
} {
  const text = normalizeText(value);
  if (!text) return { status: 'UNKNOWN', statusKnown: false };
  const key = text.toUpperCase().replace(/[\s-]+/g, '_');
  const mapped = STATUS_ALIASES[key] ?? STATUS_ALIASES[key.replace(/_/g, '')];
  if (!mapped) return { status: 'UNKNOWN', statusKnown: false };
  if (mapped === 'UNKNOWN') return { status: 'UNKNOWN', statusKnown: false };
  return { status: mapped, statusKnown: true };
}

/**
 * Coordinates must be real. 0/0 is rejected because it is the classic symptom
 * of a provider shipping a placeholder rather than an actual location.
 */
export function normalizeCoordinates(
  lat: unknown,
  lng: unknown
): { latitude: number | null; longitude: number | null } {
  const latitude = normalizeNumber(lat);
  const longitude = normalizeNumber(lng);
  if (latitude === null || longitude === null) {
    return { latitude: null, longitude: null };
  }
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return { latitude: null, longitude: null };
  }
  if (latitude === 0 && longitude === 0) {
    return { latitude: null, longitude: null };
  }
  return { latitude, longitude };
}

/** ~110 m cell used to pre-filter coordinate-based duplicate candidates. */
export function buildGeoKey(
  latitude: number | null,
  longitude: number | null
): string | null {
  if (latitude === null || longitude === null) return null;
  return `${latitude.toFixed(3)},${longitude.toFixed(3)}`;
}

/** Name/operator/city fingerprint for exact duplicate detection. */
export function buildDedupeKey(
  name: string | null,
  operator: string | null,
  city: string | null
): string | null {
  const norm = (v: string | null) =>
    (v || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const parts = [norm(name), norm(operator), norm(city)];
  if (!parts[0] && !parts[1]) return null;
  return parts.join('|');
}

const EARTH_RADIUS_M = 6_371_000;

export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function normalizeCurrency(value: unknown): string | null {
  const text = normalizeText(value);
  if (!text) return null;
  const upper = text.toUpperCase();
  return /^[A-Z]{3}$/.test(upper) ? upper : null;
}

/** A station needs at least an identity and a place to be worth storing. */
export function isUsableStation(input: {
  externalId: string | null;
  name: string | null;
  latitude: number | null;
  longitude: number | null;
}): boolean {
  if (input.externalId) return true;
  if (input.name && input.latitude !== null && input.longitude !== null) return true;
  return false;
}
