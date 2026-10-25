import { sql } from './connection';
import { activity, DEFAULT_ACTOR } from './activity';
import { buildSet, toEnum, toNullableEnum, toNumber, toRequiredNumber, toRequiredText, toText } from './crm-rows';
import { dedupeKeyOf, newPublicId, normalizeName } from '../services/crm-identity';
import { scoreModelAgainst, type DuplicateConfidence } from '../services/duplicate-review';
import {
  DUPLICATE_DECISIONS,
  DUPLICATE_SCORES,
  MODEL_REVIEW_STATUSES,
  PUBLICATION_STATUSES,
  type DuplicateDecision,
  type DuplicateScore,
  type ModelReviewStatus,
  type PublicationStatus,
  type VehicleModel,
} from '../services/crm-types';

/** Engine-portable "now" (`datetime('now')` on SQLite, `now()` on Postgres). */
const NOW = sql.nowExpr;

/**
 * Canonical vehicle models (C2, C24-C26).
 *
 * The rule this file exists to enforce, and the one easiest to break by
 * accident: **identity is never proven by a key.** `make_key`, `model_key` and
 * `dedupe_key` are normalized text used to *find candidates*. Creating a model
 * that shares a `dedupe_key` with an existing one is allowed and produces a
 * **flagged duplicate candidate** (optionally), never a merge and never a
 * constraint violation.
 *
 * `variant` and `trim` are first-class columns for exactly that reason: they are
 * what a human uses to tell "Qin Plus" from "Qin Plus Plus".
 *
 * Publication is a separate axis from review (C32): `review_status` says whether
 * the internal record is complete; `publication_status` says whether it is on the
 * public site. Nothing here writes to `cars` — that is the S8 gate's job.
 */

interface Row {
  id: number;
  public_id: string;
  make: string;
  model: string;
  variant: string | null;
  trim: string | null;
  model_year: number | null;
  body_style: string | null;
  powertrain_type: string | null;
  canonical_specs_json: string | null;
  make_key: string;
  model_key: string;
  dedupe_key: string;
  review_status: string | null;
  duplicate_of_id: number | null;
  duplicate_score: string | null;
  duplicate_decision: string | null;
  duplicate_decided_by: string | null;
  duplicate_decided_at: string | null;
  publication_status: string | null;
  published_car_id: number | null;
  listing_price_rwf: number | null;
  approved_by: string | null;
  approved_at: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

function parse(row: Row): VehicleModel {
  return {
    id: toRequiredNumber(row.id),
    publicId: toRequiredText(row.public_id),
    make: toRequiredText(row.make),
    model: toRequiredText(row.model),
    variant: toText(row.variant),
    trim: toText(row.trim),
    modelYear: toNumber(row.model_year),
    bodyStyle: toText(row.body_style),
    powertrainType: toText(row.powertrain_type),
    canonicalSpecsJson: toText(row.canonical_specs_json),
    makeKey: toRequiredText(row.make_key),
    modelKey: toRequiredText(row.model_key),
    dedupeKey: toRequiredText(row.dedupe_key),
    reviewStatus: toEnum(row.review_status, MODEL_REVIEW_STATUSES, 'DRAFT'),
    duplicateOfId: toNumber(row.duplicate_of_id),
    duplicateScore: toNullableEnum(row.duplicate_score, DUPLICATE_SCORES),
    duplicateDecision: toNullableEnum(row.duplicate_decision, DUPLICATE_DECISIONS),
    duplicateDecidedBy: toText(row.duplicate_decided_by),
    duplicateDecidedAt: toText(row.duplicate_decided_at),
    publicationStatus: toEnum(row.publication_status, PUBLICATION_STATUSES, 'INTERNAL'),
    publishedCarId: toNumber(row.published_car_id),
    listingPriceRwf: toNumber(row.listing_price_rwf),
    approvedBy: toText(row.approved_by),
    approvedAt: toText(row.approved_at),
    archivedAt: toText(row.archived_at),
    createdAt: toRequiredText(row.created_at),
    updatedAt: toRequiredText(row.updated_at),
  };
}

const WRITABLE = {
  make: true,
  model: true,
  variant: true,
  trim: true,
  model_year: true,
  body_style: true,
  powertrain_type: true,
  canonical_specs_json: true,
  review_status: true,
} as const;

export interface ModelInput {
  make: string;
  model: string;
  variant?: string | null;
  trim?: string | null;
  modelYear?: number | null;
  bodyStyle?: string | null;
  powertrainType?: string | null;
  canonicalSpecsJson?: string | null;
  reviewStatus?: ModelReviewStatus;
}

export interface ModelQuery {
  makeKey?: string;
  modelKey?: string;
  dedupeKey?: string;
  reviewStatus?: ModelReviewStatus;
  publicationStatus?: PublicationStatus;
  includeArchived?: boolean;
  limit?: number;
}

export interface Candidate {
  model: VehicleModel;
  /** Why this model is a candidate, in words an admin can read. */
  reason: string;
  /** True when the normalized identity matches exactly (same year, no variant). */
  exact: boolean;
  /**
   * Duplicate-review evidence from the parallel CRM scorer (OD-3). Additive:
   * `reason`/`exact` above remain the route's contract, and nothing here writes
   * or links. Present so a reviewer sees a confidence and its reasons alongside
   * the candidate, without the CRM depending on the discovery scorer.
   */
  match?: { confidence: DuplicateConfidence; score: number; reasons: string[] };
}

export const vehicleModels = {
  async create(input: ModelInput, actor = DEFAULT_ACTOR): Promise<VehicleModel> {
    const publicId = newPublicId('mdl');
    const makeKey = normalizeName(input.make);
    const modelKey = normalizeName(input.model);
    const dedupeKey = dedupeKeyOf({ make: input.make, model: input.model, modelYear: input.modelYear });

    const id = await sql.insert(
      `INSERT INTO vehicle_models
         (public_id, make, model, variant, trim, model_year, body_style, powertrain_type,
          canonical_specs_json, make_key, model_key, dedupe_key, review_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        publicId,
        input.make,
        input.model,
        input.variant ?? null,
        input.trim ?? null,
        input.modelYear ?? null,
        input.bodyStyle ?? null,
        input.powertrainType ?? null,
        input.canonicalSpecsJson ?? null,
        makeKey,
        modelKey,
        dedupeKey,
        input.reviewStatus ?? 'DRAFT',
      ]
    );

    await activity.log({
      subjectType: 'vehicle_model',
      subjectId: id,
      actor,
      action: 'vehicle_model_created',
      toState: input.reviewStatus ?? 'DRAFT',
      detail: { make: input.make, model: input.model, variant: input.variant ?? null, modelYear: input.modelYear ?? null },
    });

    const created = await this.get(id);
    if (!created) throw new Error('vehicle model was not persisted');
    return created;
  },

  async get(id: number): Promise<VehicleModel | null> {
    const row = await sql.get<Row>('SELECT * FROM vehicle_models WHERE id = ?', [id]);
    return row ? parse(row) : null;
  },

  async findByPublicId(publicId: string): Promise<VehicleModel | null> {
    const row = await sql.get<Row>('SELECT * FROM vehicle_models WHERE public_id = ?', [publicId]);
    return row ? parse(row) : null;
  },

  async list(query: ModelQuery = {}): Promise<VehicleModel[]> {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (!query.includeArchived) where.push('archived_at IS NULL');
    if (query.makeKey) {
      where.push('make_key = ?');
      params.push(query.makeKey);
    }
    if (query.modelKey) {
      where.push('model_key = ?');
      params.push(query.modelKey);
    }
    if (query.dedupeKey) {
      where.push('dedupe_key = ?');
      params.push(query.dedupeKey);
    }
    if (query.reviewStatus) {
      where.push('review_status = ?');
      params.push(query.reviewStatus);
    }
    if (query.publicationStatus) {
      where.push('publication_status = ?');
      params.push(query.publicationStatus);
    }

    params.push(capLimit(query.limit));
    const rows = await sql.all<Row>(
      `SELECT * FROM vehicle_models
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY make ASC, model ASC, model_year DESC, id ASC
        LIMIT ?`,
      params
    );
    return rows.map(parse);
  },

  /**
   * Near-match candidates for a model about to be created (plan §6.6).
   *
   * **Suggests only.** This returns records for a human to compare — including
   * `variant`, `trim` and year, which are what distinguish two real models. It
   * performs no write and passes no judgement.
   *
   * Two tiers: an exact `dedupe_key` match (same make, model and year) and a
   * looser `make_key`+`model_key` sweep across all years, which is what surfaces
   * "Qin Plus" beside "Qin Plus Plus".
   */
  async candidates(
    input: {
      make: string;
      model: string;
      modelYear?: number | null;
      // The distinguishing fields the OD-3 scorer needs to reach its `probable`
      // band ("same make, model, year and variant"). Optional and additive: the
      // candidate sweep below still selects on make+model+year only, so passing
      // them narrows the *verdict*, never the set of rows returned.
      variant?: string | null;
      trim?: string | null;
      bodyStyle?: string | null;
      powertrainType?: string | null;
    },
    limit = 10
  ): Promise<Candidate[]> {
    const makeKey = normalizeName(input.make);
    const modelKey = normalizeName(input.model);
    const dedupeKey = dedupeKeyOf(input);

    const rows = await sql.all<Row>(
      `SELECT * FROM vehicle_models
        WHERE archived_at IS NULL
          AND (dedupe_key = ? OR (make_key = ? AND model_key = ?))
        ORDER BY dedupe_key DESC, model_year DESC, id ASC
        LIMIT ?`,
      [dedupeKey, makeKey, modelKey, capLimit(limit)]
    );

    return rows.map((row) => {
      const model = parse(row);
      const exact = model.dedupeKey === dedupeKey;
      // Additive evidence from the parallel CRM scorer (OD-3). The subject is the
      // model being created; `row` is the existing candidate. Scored only when the
      // candidate shares make+model, so a cross-model neighbour is left unscored.
      // The subject's distinguishing fields are passed through when supplied, so a
      // shared variant can reach the scorer's `probable` band rather than being
      // pinned at `possible`.
      const verdict = scoreModelAgainst(
        {
          id: 0,
          make: input.make,
          model: input.model,
          modelYear: input.modelYear ?? null,
          variant: input.variant ?? null,
          trim: input.trim ?? null,
          bodyStyle: input.bodyStyle ?? null,
          powertrainType: input.powertrainType ?? null,
        },
        {
          id: model.id,
          make: model.make,
          model: model.model,
          modelYear: model.modelYear,
          variant: model.variant,
          trim: model.trim,
          bodyStyle: model.bodyStyle,
          powertrainType: model.powertrainType,
        }
      );
      return {
        model,
        exact,
        reason: exact
          ? 'same make, model and year'
          : model.modelYear === null
            ? 'same make and model, year not stated'
            : `same make and model, different year (${model.modelYear})`,
        match: { confidence: verdict.confidence, score: verdict.score, reasons: verdict.reasons },
      };
    });
  },

  async update(id: number, patch: Partial<ModelInput>, actor = DEFAULT_ACTOR): Promise<VehicleModel | null> {
    const current = await this.get(id);
    if (!current) return null;

    const columns = Object.fromEntries(Object.keys(WRITABLE).map((k) => [k, true])) as Record<string, true>;
    const snake: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      const col = key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
      if (col === 'review_status') continue; // has its own method, so it is always logged
      snake[col] = value;
    }

    // Recompute the advisory keys when identity text changes. They are derived,
    // never supplied by the caller.
    const make = (snake.make as string | undefined) ?? current.make;
    const model = (snake.model as string | undefined) ?? current.model;
    const year =
      snake.model_year !== undefined ? (snake.model_year as number | null) : current.modelYear;
    snake.make_key = normalizeName(make);
    snake.model_key = normalizeName(model);
    snake.dedupe_key = dedupeKeyOf({ make, model, modelYear: year });
    columns.make_key = true;
    columns.model_key = true;
    columns.dedupe_key = true;

    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const key of Object.keys(snake)) {
      before[key] = (current as unknown as Record<string, unknown>)[toCamel(key)] ?? null;
      after[key] = snake[key];
    }

    const { sql: setSql, values } = buildSet(snake, columns);
    if (!setSql) return current;

    await sql.run(`UPDATE vehicle_models SET ${setSql}, updated_at = ${NOW} WHERE id = ?`, [...values, id]);
    await activity.log({
      subjectType: 'vehicle_model',
      subjectId: id,
      actor,
      action: 'vehicle_model_updated',
      detail: { before, after },
    });

    return this.get(id);
  },

  async setReviewStatus(id: number, status: ModelReviewStatus, actor = DEFAULT_ACTOR): Promise<VehicleModel | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (current.reviewStatus === status) return current;

    await sql.run(`UPDATE vehicle_models SET review_status = ?, updated_at = ${NOW} WHERE id = ?`, [status, id]);
    await activity.log({
      subjectType: 'vehicle_model',
      subjectId: id,
      actor,
      action: 'vehicle_model_updated',
      fromState: current.reviewStatus,
      toState: status,
      detail: { field: 'review_status' },
    });

    return this.get(id);
  },

  /**
   * Records the administrator's public listing price for a model (§S1-2).
   *
   * This is the **only** writer of `listing_price_rwf`, mirroring the discovery
   * rule that only an explicit admin price call writes `retail_price_rwf`
   * (`src/db/discovery.ts:579`). A dealer's `asking_price` is never consulted, and
   * **never reaches this column** (C4).
   */
  async setListingPrice(id: number, priceRwf: number | null, actor = DEFAULT_ACTOR): Promise<VehicleModel | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (priceRwf !== null && (!Number.isInteger(priceRwf) || priceRwf <= 0)) {
      throw new Error('listing price must be a positive whole number of RWF');
    }
    if (current.listingPriceRwf === priceRwf) return current;

    await sql.run(
      `UPDATE vehicle_models SET listing_price_rwf = ?, updated_at = ${NOW} WHERE id = ?`,
      [priceRwf, id]
    );
    await activity.log({
      subjectType: 'vehicle_model',
      subjectId: id,
      actor,
      action: 'listing_price_set',
      fromState: current.listingPriceRwf == null ? null : String(current.listingPriceRwf),
      toState: priceRwf == null ? null : String(priceRwf),
      detail: { listingPriceRwf: priceRwf },
    });

    return this.get(id);
  },

  /**
   * Records that the model is now on the public site and which `cars` row is its
   * listing. Written only by the S8 publish gate (`src/services/crm-publish.ts`).
   *
   * This is the **only** place `published_car_id` is set. It is a plain integer,
   * deliberately not a foreign key: `cars` is a JSON-document table, and a
   * publication decision must never cascade into deleting a public row (§7.6).
   */
  async markPublished(id: number, carId: number, actor = DEFAULT_ACTOR): Promise<VehicleModel | null> {
    const current = await this.get(id);
    if (!current) return null;

    await sql.run(
      `UPDATE vehicle_models
          SET publication_status = 'PUBLISHED', published_car_id = ?, approved_by = ?, approved_at = ${NOW},
              updated_at = ${NOW}
        WHERE id = ?`,
      [carId, actor, id]
    );
    await activity.log({
      subjectType: 'vehicle_model',
      subjectId: id,
      actor,
      action: 'model_published',
      fromState: current.publicationStatus,
      toState: 'PUBLISHED',
      detail: { carId },
    });

    return this.get(id);
  },

  /**
   * Moves `publication_status` without touching `cars` (C31).
   *
   * Used by withdrawal (OD-14, W-A): the authoritative public state is here, the
   * `cars` row is kept, and its `status` is never written.
   */
  async setPublicationStatus(
    id: number,
    status: PublicationStatus,
    actor = DEFAULT_ACTOR
  ): Promise<VehicleModel | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (current.publicationStatus === status) return current;

    await sql.run(
      `UPDATE vehicle_models SET publication_status = ?, updated_at = ${NOW} WHERE id = ?`,
      [status, id]
    );
    await activity.log({
      subjectType: 'vehicle_model',
      subjectId: id,
      actor,
      action: 'model_updated',
      fromState: current.publicationStatus,
      toState: status,
      detail: { field: 'publication_status' },
    });

    return this.get(id);
  },

  /**
   * Records a duplicate **flag**: "these look alike, a human must decide".
   *
   * Deliberately named `flag`, not `merge`. At model level there is no merge
   * action at all (plan §7.4) — the record keeps both rows and links one to the
   * other so the queue can show the pair.
   */
  async flagDuplicate(
    id: number,
    duplicateOfId: number,
    score: DuplicateScore,
    actor = DEFAULT_ACTOR
  ): Promise<VehicleModel | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (id === duplicateOfId) throw new Error('a model cannot be a duplicate candidate of itself');

    await sql.run(
      `UPDATE vehicle_models
          SET duplicate_of_id = ?, duplicate_score = ?, updated_at = ${NOW}
        WHERE id = ?`,
      [duplicateOfId, score, id]
    );
    await activity.log({
      subjectType: 'vehicle_model',
      subjectId: id,
      actor,
      action: 'model_duplicate_flagged',
      detail: { duplicateOfId, score },
    });

    return this.get(id);
  },

  /**
   * Records the admin's decision on a flagged pair.
   *
   * `same` keeps the link and marks the decision; `distinct` clears the link.
   * **Neither merges the rows.** An unresolved flag blocks publication
   * (see `isPublicationBlocked`) but never blocks internal work.
   */
  async decideDuplicate(
    id: number,
    decision: DuplicateDecision,
    actor = DEFAULT_ACTOR
  ): Promise<VehicleModel | null> {
    const current = await this.get(id);
    if (!current) return null;

    await sql.run(
      `UPDATE vehicle_models
          SET duplicate_decision = ?, duplicate_decided_by = ?, duplicate_decided_at = ${NOW},
              duplicate_of_id = CASE WHEN ? = 'distinct' THEN NULL ELSE duplicate_of_id END,
              updated_at = ${NOW}
        WHERE id = ?`,
      [decision, actor, decision, id]
    );
    await activity.log({
      subjectType: 'vehicle_model',
      subjectId: id,
      actor,
      action: 'model_duplicate_decided',
      fromState: current.duplicateDecision,
      toState: decision,
      detail: { duplicateOfId: current.duplicateOfId },
    });

    return this.get(id);
  },

  /**
   * Whether an unresolved duplicate flag should block publication (§6.6).
   *
   * Blocks only when the model is linked to another model with **no decision
   * recorded**. A `distinct` decision clears the link, so it never blocks.
   */
  isPublicationBlocked(model: VehicleModel): boolean {
    return model.duplicateOfId !== null && model.duplicateDecision === null;
  },
};

function toCamel(key: string): string {
  return key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

function capLimit(limit?: number): number {
  if (!limit || !Number.isFinite(limit) || limit <= 0) return 500;
  return Math.min(Math.floor(limit), 500);
}

export const MODEL_WRITABLE_FIELDS = Object.keys(WRITABLE);
