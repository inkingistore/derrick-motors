import { sql } from './connection';
import { activity, DEFAULT_ACTOR } from './activity';
import { buildSet, isArchived, toEnum, toNullableEnum, toNumber, toRequiredNumber, toRequiredText, toText } from './crm-rows';
import { formatInternalRef, internalRefSequence, newPublicId } from '../services/crm-identity';
import { scoreVehicleAgainst, type DuplicateConfidence } from '../services/duplicate-review';
import {
  DUPLICATE_DECISIONS,
  DUPLICATE_SCORES,
  OPERATIONAL_STATUSES,
  type DuplicateDecision,
  type DuplicateScore,
  type OperationalStatus,
  type PhysicalVehicle,
} from '../services/crm-types';

/** Engine-portable "now" (`datetime('now')` on SQLite, `now()` on Postgres). */
const NOW = sql.nowExpr;

/**
 * Individual physical vehicles — one row per real car (C26, C27).
 *
 * Two units of the same model are **two rows** and nothing here collapses them.
 * `internal_ref` is a generated serial (`DM-<year>-<sequence>`) used to talk
 * about a specific car; it is deliberately **not** an identity claim, and its
 * uniqueness is what makes it safe as a reference rather than as evidence that
 * two cars are the same car.
 *
 * `operational_status` is internal only and is **never written to `cars.status`**
 * (C31). The two live in different tables and mean different things.
 */

interface Row {
  id: number;
  public_id: string;
  internal_ref: string;
  model_id: number;
  vin: string | null;
  plate: string | null;
  condition: string | null;
  mileage_km: number | null;
  exterior_color: string | null;
  interior_color: string | null;
  location: string | null;
  ownership: string | null;
  operational_status: string | null;
  cars_id: number | null;
  duplicate_of_id: number | null;
  duplicate_score: string | null;
  duplicate_decision: string | null;
  duplicate_decided_by: string | null;
  duplicate_decided_at: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

function parse(row: Row): PhysicalVehicle {
  return {
    id: toRequiredNumber(row.id),
    publicId: toRequiredText(row.public_id),
    internalRef: toRequiredText(row.internal_ref),
    modelId: toRequiredNumber(row.model_id),
    vin: toText(row.vin),
    plate: toText(row.plate),
    condition: toText(row.condition),
    mileageKm: toNumber(row.mileage_km),
    exteriorColor: toText(row.exterior_color),
    interiorColor: toText(row.interior_color),
    location: toText(row.location),
    ownership: toRequiredText(row.ownership, 'unknown'),
    operationalStatus: toEnum(row.operational_status, OPERATIONAL_STATUSES, 'unknown'),
    carsId: toNumber(row.cars_id),
    duplicateOfId: toNumber(row.duplicate_of_id),
    duplicateScore: toNullableEnum(row.duplicate_score, DUPLICATE_SCORES),
    duplicateDecision: toNullableEnum(row.duplicate_decision, DUPLICATE_DECISIONS),
    duplicateDecidedBy: toText(row.duplicate_decided_by),
    duplicateDecidedAt: toText(row.duplicate_decided_at),
    archivedAt: toText(row.archived_at),
    createdAt: toRequiredText(row.created_at),
    updatedAt: toRequiredText(row.updated_at),
  };
}

const WRITABLE = {
  vin: true,
  plate: true,
  condition: true,
  mileage_km: true,
  exterior_color: true,
  interior_color: true,
  location: true,
  ownership: true,
  operational_status: true,
  cars_id: true,
} as const;

export interface VehicleInput {
  modelId: number;
  vin?: string | null;
  plate?: string | null;
  condition?: string | null;
  mileageKm?: number | null;
  exteriorColor?: string | null;
  interiorColor?: string | null;
  location?: string | null;
  ownership?: string | null;
  operationalStatus?: OperationalStatus;
  /** Links this unit to an existing website listing. Read-only over there. */
  carsId?: number | null;
}

export interface VehicleQuery {
  modelId?: number;
  operationalStatus?: OperationalStatus;
  vin?: string;
  plate?: string;
  includeArchived?: boolean;
  limit?: number;
}

export const physicalVehicles = {
  /**
   * Creates a unit, allocating the next `internal_ref` serial.
   *
   * The sequence is read and incremented inside a transaction so two concurrent
   * creates cannot mint the same reference. The reference is a label, not an
   * identity claim (see the header).
   */
  async create(input: VehicleInput, actor = DEFAULT_ACTOR): Promise<PhysicalVehicle> {
    const publicId = newPublicId('veh');
    const year = new Date().getFullYear();

    const id = await sql.tx(async () => {
      const latest = await sql.get<{ ref: string | null }>(
        "SELECT internal_ref AS ref FROM physical_vehicles ORDER BY id DESC LIMIT 1"
      );
      const next = internalRefSequence(latest?.ref ?? null) + 1;
      const internalRef = formatInternalRef(year, next);

      return sql.insert(
        `INSERT INTO physical_vehicles
           (public_id, internal_ref, model_id, vin, plate, condition, mileage_km,
            exterior_color, interior_color, location, ownership, operational_status,
            cars_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          publicId,
          internalRef,
          input.modelId,
          input.vin ?? null,
          input.plate ?? null,
          input.condition ?? null,
          input.mileageKm ?? null,
          input.exteriorColor ?? null,
          input.interiorColor ?? null,
          input.location ?? null,
          input.ownership ?? 'unknown',
          input.operationalStatus ?? 'unknown',
          input.carsId ?? null,
        ]
      );
    });

    await activity.log({
      subjectType: 'physical_vehicle',
      subjectId: id,
      actor,
      action: 'physical_vehicle_created',
      toState: input.operationalStatus ?? 'unknown',
      detail: {
        modelId: input.modelId,
        vin: input.vin ?? null,
        plate: input.plate ?? null,
        carsId: input.carsId ?? null,
      },
    });

    const created = await this.get(id);
    if (!created) throw new Error('physical vehicle was not persisted');
    return created;
  },

  async get(id: number): Promise<PhysicalVehicle | null> {
    const row = await sql.get<Row>('SELECT * FROM physical_vehicles WHERE id = ?', [id]);
    return row ? parse(row) : null;
  },

  async findByPublicId(publicId: string): Promise<PhysicalVehicle | null> {
    const row = await sql.get<Row>('SELECT * FROM physical_vehicles WHERE public_id = ?', [publicId]);
    return row ? parse(row) : null;
  },

  async list(query: VehicleQuery = {}): Promise<PhysicalVehicle[]> {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (!query.includeArchived) where.push('archived_at IS NULL');
    if (query.modelId !== undefined) {
      where.push('model_id = ?');
      params.push(query.modelId);
    }
    if (query.operationalStatus) {
      where.push('operational_status = ?');
      params.push(query.operationalStatus);
    }
    if (query.vin) {
      where.push('vin = ?');
      params.push(query.vin);
    }
    if (query.plate) {
      where.push('plate = ?');
      params.push(query.plate);
    }

    params.push(capLimit(query.limit));
    const rows = await sql.all<Row>(
      `SELECT * FROM physical_vehicles
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY id ASC
        LIMIT ?`,
      params
    );
    return rows.map(parse);
  },

  /** All units of one model. Two of them are two rows and stay two rows. */
  async forModel(modelId: number): Promise<PhysicalVehicle[]> {
    return this.list({ modelId });
  },

  async update(id: number, patch: Partial<VehicleInput>, actor = DEFAULT_ACTOR): Promise<PhysicalVehicle | null> {
    const current = await this.get(id);
    if (!current) return null;

    const columns = Object.fromEntries(Object.keys(WRITABLE).map((k) => [k, true])) as Record<string, true>;
    const snake: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      const col = key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
      snake[col] = value;
    }
    // Never changed through a generic update: the linked model is a structural
    // relationship, and identity is not a field.
    delete snake.model_id;

    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const key of Object.keys(snake)) {
      before[key] = (current as unknown as Record<string, unknown>)[toCamel(key)] ?? null;
      after[key] = snake[key];
    }

    const { sql: setSql, values } = buildSet(snake, columns);
    if (!setSql) return current;

    await sql.run(`UPDATE physical_vehicles SET ${setSql}, updated_at = ${NOW} WHERE id = ?`, [...values, id]);
    await activity.log({
      subjectType: 'physical_vehicle',
      subjectId: id,
      actor,
      action: 'physical_vehicle_updated',
      detail: { before, after },
    });

    return this.get(id);
  },

  /**
   * Candidate duplicates at vehicle level (plan §6.6), with the plan's evidence
   * scale: `vin` equality is `definite`; same model and same plate is
   * `probable`; same model plus close mileage is `possible`.
   *
   * Returns evidence for a human. **No merge is performed anywhere.**
   *
   * `match` is the parallel CRM scorer's verdict (OD-3), added alongside the
   * existing `score`/`reason` so a reviewer sees a confidence and its full
   * reasons. It is **additive**: the `score`/`reason` fields keep their exact
   * previous meaning, and nothing here writes or links.
   */
  async duplicateCandidates(
    id: number,
    options: { mileageToleranceKm?: number } = {}
  ): Promise<
    Array<{
      vehicle: PhysicalVehicle;
      score: Exclude<DuplicateScore, 'none'>;
      reason: string;
      match: { confidence: DuplicateConfidence; score: number; reasons: string[] };
    }>
  > {
    const target = await this.get(id);
    if (!target) return [];

    const tolerance = options.mileageToleranceKm ?? 500;
    const siblings = (await this.forModel(target.modelId)).filter((v) => v.id !== id);
    const found: Array<{
      vehicle: PhysicalVehicle;
      score: Exclude<DuplicateScore, 'none'>;
      reason: string;
      match: { confidence: DuplicateConfidence; score: number; reasons: string[] };
    }> = [];

    const asReview = (v: PhysicalVehicle) => ({
      id: v.id,
      modelId: v.modelId,
      vin: v.vin,
      plate: v.plate,
      mileageKm: v.mileageKm,
      exteriorColor: v.exteriorColor,
      interiorColor: v.interiorColor,
    });
    const subject = asReview(target);

    for (const other of siblings) {
      const scored = scoreVehicleAgainst(subject, asReview(other), { mileageToleranceKm: tolerance });
      const match = { confidence: scored.confidence, score: scored.score, reasons: scored.reasons };

      if (target.vin && other.vin && target.vin === other.vin) {
        found.push({ vehicle: other, score: 'definite', reason: 'same VIN', match });
        continue;
      }
      if (target.plate && other.plate && target.plate === other.plate) {
        found.push({ vehicle: other, score: 'probable', reason: 'same plate on the same model', match });
        continue;
      }
      if (
        target.mileageKm !== null &&
        other.mileageKm !== null &&
        Math.abs(target.mileageKm - other.mileageKm) <= tolerance
      ) {
        found.push({ vehicle: other, score: 'possible', reason: `mileage within ${tolerance} km on the same model`, match });
        continue;
      }
      // The legacy ladder above and the OD-3 scorer are two rule sets over the same
      // pair, so they can disagree. Where the legacy rules find nothing but the
      // scorer still judges the pair reviewable (e.g. matching colours, which the
      // plan's "shared photo" condition was a stand-in for and which the schema
      // cannot express), surface the scorer's evidence rather than dropping it: the
      // whole point of OD-3 is that the scorer is review evidence. This only ever
      // **adds** a candidate; no legacy result changes.
      if (scored.confidence === 'possible' || scored.confidence === 'probable' || scored.confidence === 'definite') {
        found.push({
          vehicle: other,
          score: scored.confidence === 'definite' ? 'definite' : scored.confidence === 'probable' ? 'probable' : 'possible',
          reason: `scorer evidence: ${scored.reasons.join('; ') || 'weak resemblance'}`,
          match,
        });
      }
    }

    return found;
  },

  async flagDuplicate(
    id: number,
    duplicateOfId: number,
    score: DuplicateScore,
    actor = DEFAULT_ACTOR
  ): Promise<PhysicalVehicle | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (id === duplicateOfId) throw new Error('a vehicle cannot be a duplicate candidate of itself');

    await sql.run(
      `UPDATE physical_vehicles
          SET duplicate_of_id = ?, duplicate_score = ?, updated_at = ${NOW}
        WHERE id = ?`,
      [duplicateOfId, score, id]
    );
    await activity.log({
      subjectType: 'physical_vehicle',
      subjectId: id,
      actor,
      action: 'vehicle_duplicate_flagged',
      detail: { duplicateOfId, score },
    });

    return this.get(id);
  },

  /** Records a decision. Like the model level, this never merges two units. */
  async decideDuplicate(
    id: number,
    decision: DuplicateDecision,
    actor = DEFAULT_ACTOR
  ): Promise<PhysicalVehicle | null> {
    const current = await this.get(id);
    if (!current) return null;

    await sql.run(
      `UPDATE physical_vehicles
          SET duplicate_decision = ?, duplicate_decided_by = ?, duplicate_decided_at = ${NOW},
              duplicate_of_id = CASE WHEN ? = 'distinct' THEN NULL ELSE duplicate_of_id END,
              updated_at = ${NOW}
        WHERE id = ?`,
      [decision, actor, decision, id]
    );
    await activity.log({
      subjectType: 'physical_vehicle',
      subjectId: id,
      actor,
      action: 'vehicle_duplicate_decided',
      fromState: current.duplicateDecision,
      toState: decision,
      detail: { duplicateOfId: current.duplicateOfId },
    });

    return this.get(id);
  },

  /** Archives a unit. Not a delete: its offers and history stay readable (§7.6). */
  async archive(id: number, reason: string | null = null, actor = DEFAULT_ACTOR): Promise<PhysicalVehicle | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (isArchived(current.archivedAt)) return current;

    await sql.run(
      `UPDATE physical_vehicles SET archived_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`,
      [id]
    );
    await activity.log({
      subjectType: 'physical_vehicle',
      subjectId: id,
      actor,
      action: 'physical_vehicle_updated',
      detail: { archived: true, reason },
    });

    return this.get(id);
  },
};

function toCamel(key: string): string {
  return key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

function capLimit(limit?: number): number {
  if (!limit || !Number.isFinite(limit) || limit <= 0) return 500;
  return Math.min(Math.floor(limit), 500);
}

export const VEHICLE_WRITABLE_FIELDS = Object.keys(WRITABLE);
