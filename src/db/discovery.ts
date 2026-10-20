import crypto from 'node:crypto';
import { sql } from './connection';
import { ensureDiscoverySchema } from './discovery-schema';

ensureDiscoverySchema();

/**
 * Vehicle-discovery repository.
 *
 * Everything that reads or writes a discovery row goes through here so the
 * three invariants below are enforced in one place rather than in each route:
 *
 *  1. Unknown specifications are stored as NULL — never a default, never 0,
 *     never an empty string standing in for a value nobody measured.
 *  2. The three prices stay separate. Nothing in this repository writes
 *     `retail_price_rwf`; only an administrator's explicit price call does.
 *  3. A vehicle is only ever linked to public inventory by `published_car_id`,
 *     which is written by the publish operation alone.
 */

/** SQL expression for "now" — `datetime('now')` on SQLite, `to_char(now(), …)` on Postgres. */
const NOW = sql.nowExpr;

/** Field names a discovery row may hold, as returned by the API (camelCase). */
export interface DiscoveredVehicleRow {
  id: number;
  make: string | null;
  model: string | null;
  variant: string | null;
  model_year: number | null;
  vin: string | null;
  powertrain_type: string | null;
  vehicle_condition: string | null;
  body_style: string | null;
  vehicle_type: string | null;
  transmission: string | null;
  mileage_km: number | null;
  battery_capacity_kwh: number | null;
  electric_range_km: number | null;
  motor_power_kw: number | null;
  charging_specifications: string | null;
  exterior_color: string | null;
  interior_color: string | null;
  seat_count: number | null;
  drivetrain: string | null;
  source_price: number | null;
  source_currency: string | null;
  reference_price_min_rwf: number | null;
  reference_price_max_rwf: number | null;
  reference_price_label: string | null;
  retail_price_rwf: number | null;
  source_key: string | null;
  source_name: string | null;
  source_url: string | null;
  external_id: string | null;
  source_title: string | null;
  source_text: string | null;
  availability_status: string;
  primary_image: string | null;
  images_json: string | null;
  image_attribution: string | null;
  images_stored: number;
  review_status: string;
  verification_status: string;
  data_completeness: number;
  incomplete_fields: string | null;
  approved_by: string | null;
  approved_at: string | null;
  published_car_id: number | null;
  rejected_reason: string | null;
  dedupe_key: string | null;
  duplicate_of_id: number | null;
  duplicate_score: number | null;
  duplicate_decision: string | null;
  discovered_at: string;
  last_seen_at: string | null;
  last_verified_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SourceRow {
  id: number;
  source_key: string;
  display_name: string;
  tier: string;
  kind: string;
  base_url: string | null;
  language: string | null;
  country: string | null;
  access_mode: string;
  enabled: number;
  robots_policy: string;
  rate_limit_json: string | null;
  config_json: string | null;
  docs_url: string | null;
  license_note: string | null;
  status: string;
  last_error: string | null;
  last_attempt_at: string | null;
  last_success_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface RunRow {
  id: number;
  source_key: string;
  status: string;
  trigger: string;
  attempt: number;
  found: number;
  imported: number;
  updated: number;
  unchanged: number;
  duplicates: number;
  skipped_ineligible: number;
  skipped_invalid: number;
  images_downloaded: number;
  http_requests: number;
  robots_disallowed: number;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface ErrorRow {
  id: number;
  run_id: number | null;
  source_key: string | null;
  stage: string;
  source_url: string | null;
  message: string;
  detail: string | null;
  blocked: number;
  created_at: string;
}

/** One canonical listing on somebody else's site, pointing at a discovery. */
export interface SourceLinkRow {
  id: number;
  vehicle_id: number;
  source_key: string;
  source_url: string;
  external_id: string | null;
  source_price: number | null;
  source_currency: string | null;
  title: string | null;
  first_seen_at: string;
  last_seen_at: string;
}

/* ------------------------------------------------------------------ */
/* Normalization helpers                                              */
/* ------------------------------------------------------------------ */

/** Trims and returns null for anything empty, so "no value" is always NULL. */
function textOrNull(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === '' || s === 'null' || s === 'undefined' ? null : s;
}

/** Numbers arrive as strings from sources; anything unparseable becomes NULL. */
function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[, ]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function intOrNull(v: unknown): number | null {
  const n = numOrNull(v);
  return n === null ? null : Math.round(n);
}

function text(v: unknown): string {
  return textOrNull(v) ?? '';
}

/**
 * Builds the identity key used for duplicate detection.
 *
 * Only fields that genuinely identify a unit participate. `mileage` is
 * deliberately excluded from the key (the same model can be listed with the same
 * mileage by two sellers and still be two different cars), but it is compared
 * separately when scoring probable duplicates.
 *
 * Returns null when there is not enough identity to compare on — a record with
 * only a make must never be treated as a duplicate of another single-make
 * record, since different models of the same brand are different cars.
 */
export function buildDedupeKey(v: {
  make?: unknown;
  model?: unknown;
  year?: unknown;
  variant?: unknown;
}): string | null {
  const make = textOrNull(v.make)?.toLowerCase().replace(/\s+/g, ' ');
  const model = textOrNull(v.model)?.toLowerCase().replace(/\s+/g, ' ');
  if (!make || !model) return null;
  const year = intOrNull(v.year);
  const variant = textOrNull(v.variant)?.toLowerCase().replace(/\s+/g, ' ');
  return [make, model, year ?? '', variant ?? ''].join('|');
}

/**
 * Completeness score: the share of required identity/spec fields actually known.
 *
 * Field list is fixed so a score means the same thing across records and can be
 * compared in the admin list. Deliberately counts only fields a source can state;
 * no field is credited for being inferred.
 */
const COMPLETENESS_FIELDS = [
  'make',
  'model',
  'model_year',
  'powertrain_type',
  'body_style',
  'transmission',
  'battery_capacity_kwh',
  'electric_range_km',
  'source_price',
] as const;

export function completenessOf(v: Record<string, unknown>): number {
  let known = 0;
  for (const field of COMPLETENESS_FIELDS) {
    if (v[field] !== null && v[field] !== undefined && v[field] !== '') known += 1;
  }
  return Math.round((known / COMPLETENESS_FIELDS.length) * 100) / 100;
}

/* ------------------------------------------------------------------ */
/* Discovered vehicles                                                 */
/* ------------------------------------------------------------------ */

export interface NewDiscoveredVehicle {
  make?: unknown;
  model?: unknown;
  variant?: unknown;
  modelYear?: unknown;
  vin?: unknown;
  powertrainType?: unknown;
  vehicleCondition?: unknown;
  bodyStyle?: unknown;
  vehicleType?: unknown;
  transmission?: unknown;
  mileageKm?: unknown;
  batteryCapacityKwh?: unknown;
  electricRangeKm?: unknown;
  motorPowerKw?: unknown;
  chargingSpecifications?: unknown;
  exteriorColor?: unknown;
  interiorColor?: unknown;
  seatCount?: unknown;
  drivetrain?: unknown;
  sourcePrice?: unknown;
  sourceCurrency?: unknown;
  sourceKey?: unknown;
  sourceName?: unknown;
  sourceUrl?: unknown;
  externalId?: unknown;
  sourceTitle?: unknown;
  sourceText?: unknown;
  availabilityStatus?: unknown;
  primaryImage?: unknown;
  images?: unknown;
  imagesStored?: unknown;
  imageAttribution?: unknown;
  reviewStatus?: unknown;
  verificationStatus?: unknown;
}

/** Column mapping for the fields a discovery write may touch. */
const FIELD_COLUMNS = [
  ['make', 'make'],
  ['model', 'model'],
  ['variant', 'variant'],
  ['modelYear', 'model_year'],
  ['vin', 'vin'],
  ['powertrainType', 'powertrain_type'],
  ['vehicleCondition', 'vehicle_condition'],
  ['bodyStyle', 'body_style'],
  ['vehicleType', 'vehicle_type'],
  ['transmission', 'transmission'],
  ['mileageKm', 'mileage_km'],
  ['batteryCapacityKwh', 'battery_capacity_kwh'],
  ['electricRangeKm', 'electric_range_km'],
  ['motorPowerKw', 'motor_power_kw'],
  ['chargingSpecifications', 'charging_specifications'],
  ['exteriorColor', 'exterior_color'],
  ['interiorColor', 'interior_color'],
  ['seatCount', 'seat_count'],
  ['drivetrain', 'drivetrain'],
  ['sourcePrice', 'source_price'],
  ['sourceCurrency', 'source_currency'],
  ['sourceKey', 'source_key'],
  ['sourceName', 'source_name'],
  ['sourceUrl', 'source_url'],
  ['externalId', 'external_id'],
  ['sourceTitle', 'source_title'],
  ['sourceText', 'source_text'],
  ['availabilityStatus', 'availability_status'],
  ['primaryImage', 'primary_image'],
  ['imagesStored', 'images_stored'],
  ['imageAttribution', 'image_attribution'],
  ['reviewStatus', 'review_status'],
  ['verificationStatus', 'verification_status'],
] as const;

/** Strips non-column keys (images, scores) before a generic insert. */
function normalizePayload(input: NewDiscoveredVehicle): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const images = Array.isArray(input.images) ? input.images.filter((u) => typeof u === 'string' && u.trim()) : null;

  for (const [key, column] of FIELD_COLUMNS) {
    const value = (input as Record<string, unknown>)[key];
    if (value === undefined) continue;
    // Numbers: unparseable input becomes null, never 0 (0 would be a claim).
    if (
      column === 'model_year' ||
      column === 'mileage_km' ||
      column === 'electric_range_km' ||
      column === 'seat_count' ||
      column === 'images_stored'
    ) {
      out[column] = intOrNull(value);
      continue;
    }
    if (
      column === 'battery_capacity_kwh' ||
      column === 'motor_power_kw' ||
      column === 'source_price'
    ) {
      out[column] = numOrNull(value);
      continue;
    }
    out[column] = textOrNull(value);
  }

  if (images) out.images_json = JSON.stringify(images);
  // Already-normalized payloads (a re-import merging into an existing row) pass
  // `images_json` through unchanged; without this the second normalization pass
  // would silently drop the image list because it is not a source key.
  const existingJson = (input as Record<string, unknown>).images_json;
  if (!images && typeof existingJson === 'string') out.images_json = existingJson;
  return out;
}

export const discoveredVehicles = {
  /** Inserts a discovery, or updates it in place when the same external listing returns. */
  async upsert(input: NewDiscoveredVehicle): Promise<{ id: number; outcome: 'inserted' | 'updated' | 'unchanged' }> {
    const payload = normalizePayload(input);
    const sourceKey = textOrNull(payload.source_key);
    const externalId = textOrNull(payload.external_id);

    payload.dedupe_key = buildDedupeKey(payload);
    payload.data_completeness = completenessOf(payload);

    const now = new Date().toISOString();

    // Same source + same external id => the same listing. Re-import it rather
    // than creating a second row, so repeated runs stay idempotent.
    if (sourceKey && externalId) {
      const existing = await sql.get<DiscoveredVehicleRow>(
        'SELECT * FROM discovered_vehicles WHERE source_key = ? AND external_id = ?',
        [sourceKey, externalId]
      );
      if (existing) {
        // A re-crawl that publishes fewer facts than the first pass must not
        // erase what we already know: a null in a source re-import means
        // "this source did not say it this time", not "it was never true".
        // Administrative edits go through `update()` directly and may still
        // clear a field deliberately.
        const merged: Record<string, unknown> = {};
        for (const [column, value] of Object.entries(payload)) {
          if (value === null && (existing as unknown as Record<string, unknown>)[column] != null) continue;
          merged[column] = value;
        }
        const changed = await this.update(existing.id, merged);
        return { id: existing.id, outcome: changed ? 'updated' : 'unchanged' };
      }
    }

    const columns = Object.keys(payload);
    // Payload values are already typed by `normalizePayload` (string | number |
    // null), but `Object.values` widens them to `unknown`, so the cast states
    // the contract the normalizer guarantees.
    const values = Object.values(payload).map((v) => (v === undefined ? null : v)) as Array<
      string | number | null
    >;
    const placeholders = columns.map(() => '?').join(', ');
    const id = await sql.insert(
      `INSERT INTO discovered_vehicles (${columns.join(', ')}, discovered_at, last_seen_at)
       VALUES (${placeholders}, ?, ?)`,
      [...values, now, now]
    );
    return { id, outcome: 'inserted' };
  },

  /** Applies a patch. Returns true only when a stored value actually changed. */
  async update(id: number, patch: Record<string, unknown>): Promise<boolean> {
    const existing = await this.get(id);
    if (!existing) return false;

    const payload = normalizePayload(patch as NewDiscoveredVehicle);
    delete payload.dedupe_key;
    delete payload.data_completeness;

    const sets: string[] = [];
    const params: Array<string | number | null> = [];
    let changed = false;

    for (const [column, value] of Object.entries(payload)) {
      const current = (existing as unknown as Record<string, unknown>)[column];
      if (current === value) continue;
      // Compare numerically so "12.5" and 12.5 are the same value.
      if (typeof value === 'number' && typeof current === 'number' && value === current) continue;
      sets.push(`${column} = ?`);
      params.push(value as string | number | null);
      changed = true;
    }

    if (!changed) return false;

    // Identity can change through an admin edit (fixing a mistyped model, for
    // example), so the derived duplicate key and completeness score are
    // recomputed from the merged row rather than left pointing at the old name.
    const mergedRow = { ...existing, ...payload } as unknown as Record<string, unknown>;
    const dedupeKey = buildDedupeKey(mergedRow);
    const completeness = completenessOf(mergedRow);
    if (dedupeKey !== existing.dedupe_key) {
      sets.push('dedupe_key = ?');
      params.push(dedupeKey);
    }
    if (completeness !== existing.data_completeness) {
      sets.push('data_completeness = ?');
      params.push(completeness);
    }

    sets.push(`updated_at = ${NOW}`);
    params.push(id);
    await sql.run(`UPDATE discovered_vehicles SET ${sets.join(', ')} WHERE id = ?`, params);
    return true;
  },

  async get(id: number): Promise<DiscoveredVehicleRow | null> {
    const row = await sql.get<DiscoveredVehicleRow>(
      'SELECT * FROM discovered_vehicles WHERE id = ?',
      [id]
    );
    return row ?? null;
  },

  async all(): Promise<DiscoveredVehicleRow[]> {
    return sql.all<DiscoveredVehicleRow>('SELECT * FROM discovered_vehicles ORDER BY id DESC');
  },

  async count(): Promise<number> {
    const row = await sql.get<{ n: number | bigint }>('SELECT COUNT(*) AS n FROM discovered_vehicles');
    return Number(row?.n ?? 0);
  },

  /** Looks up the canonical vehicle a new candidate may duplicate. */
  async findByDedupeKey(key: string | null): Promise<DiscoveredVehicleRow | null> {
    if (!key) return null;
    const row = await sql.get<DiscoveredVehicleRow>(
      'SELECT * FROM discovered_vehicles WHERE dedupe_key = ? ORDER BY id LIMIT 1',
      [key]
    );
    return row ?? null;
  },

  /**
   * Candidate rows sharing a make, for duplicate scoring.
   *
   * Filtered by make only and scored in JavaScript, because two sources can
   * write the same model with different punctuation and a SQL equality test
   * would miss exactly the duplicates this is meant to find.
   */
  async findByIdentity(make: string | null | undefined): Promise<DiscoveredVehicleRow[]> {
    const value = typeof make === 'string' ? make.trim() : '';
    if (!value) return [];
    return sql.all<DiscoveredVehicleRow>(
      'SELECT * FROM discovered_vehicles WHERE lower(make) = lower(?) ORDER BY id',
      [value]
    );
  },

  /** Lists rows for the admin views, newest activity first. */
  async list(filter: {
    reviewStatus?: string | string[];
    duplicatesOnly?: boolean;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<DiscoveredVehicleRow[]> {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (filter.reviewStatus) {
      const statuses = Array.isArray(filter.reviewStatus) ? filter.reviewStatus : [filter.reviewStatus];
      if (statuses.length) {
        where.push(`review_status IN (${statuses.map(() => '?').join(', ')})`);
        params.push(...statuses);
      }
    }
    if (filter.duplicatesOnly) {
      where.push('duplicate_of_id IS NOT NULL AND duplicate_decision IS NULL');
    }
    if (filter.search) {
      where.push('(lower(COALESCE(make, \'\')) LIKE ? OR lower(COALESCE(model, \'\')) LIKE ? OR lower(COALESCE(variant, \'\')) LIKE ?)');
      const like = `%${filter.search.toLowerCase()}%`;
      params.push(like, like, like);
    }

    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
    const offset = Math.max(filter.offset ?? 0, 0);
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    params.push(limit, offset);

    return sql.all<DiscoveredVehicleRow>(
      `SELECT * FROM discovered_vehicles ${clause} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`,
      params
    );
  },

  /** Per-status counts, for the dashboard tiles. */
  async statusCounts(): Promise<Record<string, number>> {
    const rows = await sql.all<{ review_status: string; n: number | bigint }>(
      'SELECT review_status, COUNT(*) AS n FROM discovered_vehicles GROUP BY review_status'
    );
    const out: Record<string, number> = {};
    for (const row of rows) out[row.review_status] = Number(row.n);
    return out;
  },

  /** Records that a source still lists this vehicle (it has not disappeared). */
  async markSeen(id: number): Promise<void> {
    await sql.run(
      `UPDATE discovered_vehicles SET last_seen_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`,
      [id]
    );
  },

  async findBySource(sourceKey: string, externalId: string): Promise<DiscoveredVehicleRow | null> {
    const row = await sql.get<DiscoveredVehicleRow>(
      'SELECT * FROM discovered_vehicles WHERE source_key = ? AND external_id = ?',
      [sourceKey, externalId]
    );
    return row ?? null;
  },

  async setReviewStatus(id: number, status: string, extra: Record<string, unknown> = {}): Promise<void> {
    const allowed = new Set([
      'DISCOVERED',
      'PENDING_REVIEW',
      'VERIFIED',
      'PRICED',
      'APPROVED',
      'PUBLISHED',
      'REJECTED',
      'ARCHIVED',
      'NEEDS_DATA',
      'POSSIBLE_DUPLICATE',
      'SOURCE_UNAVAILABLE',
    ]);
    if (!allowed.has(status)) throw new Error(`Unknown review status: ${status}`);

    const sets = ['review_status = ?', `updated_at = ${NOW}`];
    const params: Array<string | number | null> = [status, id];
    for (const [column, value] of Object.entries(extra)) {
      sets.splice(sets.length - 1, 0, `${column} = ?`);
      params.splice(params.length - 1, 0, value as string | number | null);
    }
    await sql.run(`UPDATE discovered_vehicles SET ${sets.join(', ')} WHERE id = ?`, params);
  },

  /** Explicit administrator price entry — the only writer of `retail_price_rwf`. */
  async setRetailPrice(id: number, priceRwf: number): Promise<boolean> {
    const r = await sql.run(
      `UPDATE discovered_vehicles SET retail_price_rwf = ?, updated_at = ${NOW} WHERE id = ?`,
      [Math.round(priceRwf), id]
    );
    return r.changes > 0;
  },

  /** Marks a discovery as published, linking it to the created public car. */
  async markPublished(id: number, carId: number, actor: string): Promise<void> {
    await sql.run(
      `UPDATE discovered_vehicles
       SET published_car_id = ?, review_status = 'PUBLISHED',
           approved_by = COALESCE(approved_by, ?), approved_at = COALESCE(approved_at, ${NOW}),
           updated_at = ${NOW}
       WHERE id = ?`,
      [carId, actor, id]
    );
  },

  async setDuplicate(id: number, duplicateOfId: number | null, score: number | null, decision: string | null): Promise<void> {
    await sql.run(
      `UPDATE discovered_vehicles
       SET duplicate_of_id = ?, duplicate_score = ?, duplicate_decision = ?, updated_at = ${NOW}
       WHERE id = ?`,
      [duplicateOfId, score, decision, id]
    );
  },

  async remove(id: number): Promise<void> {
    // Child rows go first so no link or decision is left pointing at a record
    // that no longer exists.
    await sql.run('DELETE FROM discovery_source_links WHERE vehicle_id = ?', [id]);
    await sql.run('DELETE FROM discovery_decisions WHERE vehicle_id = ?', [id]);
    await sql.run('DELETE FROM discovered_vehicles WHERE id = ?', [id]);
  },
};

/* ------------------------------------------------------------------ */
/* Sources                                                             */
/* ------------------------------------------------------------------ */

export const discoverySources = {
  async upsert(input: {
    sourceKey: string;
    displayName: string;
    tier?: string;
    kind?: string;
    baseUrl?: string | null;
    language?: string | null;
    country?: string | null;
    accessMode?: string;
    enabled?: boolean;
    robotsPolicy?: string;
    rateLimit?: unknown;
    config?: unknown;
    docsUrl?: string | null;
    licenseNote?: string | null;
  }): Promise<SourceRow> {
    const existing = await this.get(input.sourceKey);

    if (existing) {
      await sql.run(
        `UPDATE discovery_sources
         SET display_name = ?, tier = ?, kind = ?, base_url = ?, language = ?, country = ?,
             access_mode = ?, robots_policy = ?, rate_limit_json = ?, config_json = ?,
             docs_url = ?, license_note = ?,
             enabled = CASE WHEN ? THEN ? ELSE enabled END,
             updated_at = ${NOW}
         WHERE source_key = ?`,
        [
          input.displayName,
          input.tier ?? existing.tier,
          input.kind ?? existing.kind,
          input.baseUrl === undefined ? existing.base_url : input.baseUrl,
          input.language === undefined ? existing.language : input.language,
          input.country === undefined ? existing.country : input.country,
          input.accessMode ?? existing.access_mode,
          input.robotsPolicy ?? existing.robots_policy,
          input.rateLimit === undefined ? existing.rate_limit_json : JSON.stringify(input.rateLimit ?? null),
          input.config === undefined ? existing.config_json : JSON.stringify(input.config ?? null),
          input.docsUrl === undefined ? existing.docs_url : input.docsUrl,
          input.licenseNote === undefined ? existing.license_note : input.licenseNote,
          // Only an explicit `enabled` value changes the switch, so a
          // registration refresh can never re-enable a source the admin turned off.
          input.enabled === undefined ? 0 : 1,
          input.enabled === undefined ? 0 : input.enabled ? 1 : 0,
          input.sourceKey,
        ]
      );
      return (await this.get(input.sourceKey)) as SourceRow;
    }

    await sql.run(
      `INSERT INTO discovery_sources
        (source_key, display_name, tier, kind, base_url, language, country, access_mode,
         enabled, robots_policy, rate_limit_json, config_json, docs_url, license_note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.sourceKey,
        input.displayName,
        input.tier ?? 'candidate',
        input.kind ?? 'structured',
        input.baseUrl ?? null,
        input.language ?? null,
        input.country ?? null,
        input.accessMode ?? 'public-structured',
        input.enabled ? 1 : 0,
        input.robotsPolicy ?? 'respect',
        input.rateLimit === undefined ? null : JSON.stringify(input.rateLimit ?? null),
        input.config === undefined ? null : JSON.stringify(input.config ?? null),
        input.docsUrl ?? null,
        input.licenseNote ?? null,
      ]
    );
    return (await this.get(input.sourceKey)) as SourceRow;
  },

  async get(sourceKey: string): Promise<SourceRow | null> {
    const row = await sql.get<SourceRow>(
      'SELECT * FROM discovery_sources WHERE source_key = ?',
      [sourceKey]
    );
    return row ?? null;
  },

  async all(): Promise<SourceRow[]> {
    return sql.all<SourceRow>('SELECT * FROM discovery_sources ORDER BY tier, source_key');
  },

  async enabled(): Promise<SourceRow[]> {
    return sql.all<SourceRow>(
      'SELECT * FROM discovery_sources WHERE enabled = 1 ORDER BY tier, source_key'
    );
  },

  async setEnabled(sourceKey: string, enabled: boolean): Promise<boolean> {
    const r = await sql.run(
      `UPDATE discovery_sources SET enabled = ?, updated_at = ${NOW} WHERE source_key = ?`,
      [enabled ? 1 : 0, sourceKey]
    );
    return r.changes > 0;
  },

  async updateConfig(sourceKey: string, config: unknown, rateLimit?: unknown): Promise<boolean> {
    const sets = ['config_json = ?', `updated_at = ${NOW}`];
    const params: Array<string | number | null> = [JSON.stringify(config ?? null), sourceKey];
    if (rateLimit !== undefined) {
      sets.splice(sets.length - 1, 0, 'rate_limit_json = ?');
      params.splice(params.length - 1, 0, JSON.stringify(rateLimit ?? null));
    }
    const r = await sql.run(
      `UPDATE discovery_sources SET ${sets.join(', ')} WHERE source_key = ?`,
      params
    );
    return r.changes > 0;
  },

  async markAttempt(sourceKey: string): Promise<void> {
    await sql.run(
      `UPDATE discovery_sources SET last_attempt_at = ${NOW}, updated_at = ${NOW} WHERE source_key = ?`,
      [sourceKey]
    );
  },

  async markResult(sourceKey: string, status: string, error: string | null): Promise<void> {
    await sql.run(
      `UPDATE discovery_sources
       SET status = ?, last_error = ?,
           last_success_at = CASE WHEN ? = 'ok' THEN ${NOW} ELSE last_success_at END,
           updated_at = ${NOW}
       WHERE source_key = ?`,
      [status, error, status, sourceKey]
    );
  },
};

/* ------------------------------------------------------------------ */
/* Runs, errors, links and decisions                                   */
/* ------------------------------------------------------------------ */

export const discoveryRuns = {
  async start(sourceKey: string, trigger: string, attempt = 1): Promise<number> {
    const started = new Date().toISOString();
    return sql.insert(
      `INSERT INTO discovery_runs (source_key, status, trigger, attempt, started_at)
       VALUES (?, 'running', ?, ?, ?)`,
      [sourceKey, trigger, attempt, started]
    );
  },

  async finish(
    runId: number,
    outcome: {
      status: string;
      found?: number;
      imported?: number;
      updated?: number;
      unchanged?: number;
      duplicates?: number;
      skippedIneligible?: number;
      skippedInvalid?: number;
      imagesDownloaded?: number;
      httpRequests?: number;
      robotsDisallowed?: number;
      error?: string | null;
    }
  ): Promise<void> {
    await sql.run(
      `UPDATE discovery_runs
       SET status = ?, found = ?, imported = ?, updated = ?, unchanged = ?, duplicates = ?,
           skipped_ineligible = ?, skipped_invalid = ?, images_downloaded = ?,
           http_requests = ?, robots_disallowed = ?, error = ?, finished_at = ?
       WHERE id = ?`,
      [
        outcome.status,
        outcome.found ?? 0,
        outcome.imported ?? 0,
        outcome.updated ?? 0,
        outcome.unchanged ?? 0,
        outcome.duplicates ?? 0,
        outcome.skippedIneligible ?? 0,
        outcome.skippedInvalid ?? 0,
        outcome.imagesDownloaded ?? 0,
        outcome.httpRequests ?? 0,
        outcome.robotsDisallowed ?? 0,
        outcome.error ?? null,
        new Date().toISOString(),
        runId,
      ]
    );
  },

  async recent(sourceKey?: string, limit = 50): Promise<RunRow[]> {
    if (sourceKey) {
      return sql.all<RunRow>(
        'SELECT * FROM discovery_runs WHERE source_key = ? ORDER BY started_at DESC LIMIT ?',
        [sourceKey, limit]
      );
    }
    return sql.all<RunRow>('SELECT * FROM discovery_runs ORDER BY started_at DESC LIMIT ?', [limit]);
  },
};

export const discoveryErrors = {
  async add(input: {
    runId?: number | null;
    sourceKey?: string | null;
    stage: string;
    sourceUrl?: string | null;
    message: string;
    detail?: string | null;
    blocked?: boolean;
  }): Promise<void> {
    await sql.run(
      `INSERT INTO discovery_errors (run_id, source_key, stage, source_url, message, detail, blocked)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        input.runId ?? null,
        input.sourceKey ?? null,
        input.stage,
        input.sourceUrl ?? null,
        input.message.slice(0, 1000),
        input.detail ? input.detail.slice(0, 4000) : null,
        input.blocked ? 1 : 0,
      ]
    );
  },

  async recent(limit = 100): Promise<ErrorRow[]> {
    return sql.all<ErrorRow>('SELECT * FROM discovery_errors ORDER BY created_at DESC LIMIT ?', [limit]);
  },

  async clear(): Promise<number> {
    const r = await sql.run('DELETE FROM discovery_errors');
    return r.changes;
  },
};

export const discoveryLinks = {
  async upsert(input: {
    vehicleId: number;
    sourceKey: string;
    sourceUrl: string;
    externalId?: string | null;
    sourcePrice?: number | null;
    sourceCurrency?: string | null;
    title?: string | null;
  }): Promise<void> {
    const existing = await sql.get<{ id: number }>(
      'SELECT id FROM discovery_source_links WHERE source_key = ? AND source_url = ?',
      [input.sourceKey, input.sourceUrl]
    );

    if (existing) {
      await sql.run(
        `UPDATE discovery_source_links
         SET external_id = ?, source_price = ?, source_currency = ?, title = ?, last_seen_at = ${NOW}
         WHERE id = ?`,
        [
          input.externalId ?? null,
          input.sourcePrice ?? null,
          input.sourceCurrency ?? null,
          input.title ?? null,
          existing.id,
        ]
      );
      return;
    }

    await sql.run(
      `INSERT INTO discovery_source_links
        (vehicle_id, source_key, source_url, external_id, source_price, source_currency, title)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        input.vehicleId,
        input.sourceKey,
        input.sourceUrl,
        input.externalId ?? null,
        input.sourcePrice ?? null,
        input.sourceCurrency ?? null,
        input.title ?? null,
      ]
    );
  },

  async forVehicle(vehicleId: number): Promise<SourceLinkRow[]> {
    return sql.all<SourceLinkRow>(
      'SELECT * FROM discovery_source_links WHERE vehicle_id = ? ORDER BY first_seen_at',
      [vehicleId]
    );
  },

  /**
   * Of these source URLs, which are already recorded (as a draft or published)?
   *
   * Used by search to badge a result "already imported" instead of letting the
   * same listing be pulled in twice. Chunked so a large result page cannot
   * exceed a driver's bound-parameter limit.
   */
  async findBySourceUrls(sourceUrls: string[]): Promise<Map<string, number>> {
    const found = new Map<string, number>();
    const unique = [...new Set(sourceUrls.filter(Boolean))];
    if (!unique.length) return found;
    for (let i = 0; i < unique.length; i += 200) {
      const chunk = unique.slice(i, i + 200);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = await sql.all<{ source_url: string; vehicle_id: number }>(
        `SELECT source_url, vehicle_id FROM discovery_source_links WHERE source_url IN (${placeholders})`,
        chunk
      );
      for (const row of rows) found.set(row.source_url, row.vehicle_id);
    }
    return found;
  },

  /** Moves a link to the canonical vehicle when an administrator confirms a duplicate. */
  async reassign(linkId: number, vehicleId: number): Promise<void> {
    await sql.run(
      `UPDATE discovery_source_links SET vehicle_id = ?, last_seen_at = ${NOW} WHERE id = ?`,
      [vehicleId, linkId]
    );
  },

  async removeForVehicle(vehicleId: number): Promise<void> {
    await sql.run('DELETE FROM discovery_source_links WHERE vehicle_id = ?', [vehicleId]);
  },
};

export const discoveryDecisions = {
  async add(vehicleId: number, action: string, actor: string, detail?: string | null): Promise<void> {
    await sql.run(
      'INSERT INTO discovery_decisions (vehicle_id, action, actor, detail) VALUES (?, ?, ?, ?)',
      [vehicleId, action, actor, detail ?? null]
    );
  },

  async forVehicle(vehicleId: number): Promise<Array<{ action: string; actor: string; detail: string | null; created_at: string }>> {
    return sql.all(
      'SELECT action, actor, detail, created_at FROM discovery_decisions WHERE vehicle_id = ? ORDER BY created_at DESC',
      [vehicleId]
    );
  },
};

/** Stable public id for a discovered vehicle, mirroring charging's `cs_` prefix. */
export function discoveryPublicId(sourceKey: string, externalId: string): string {
  return `dv_${crypto.createHash('sha256').update(`${sourceKey}:${externalId}`).digest('hex').slice(0, 16)}`;
}
