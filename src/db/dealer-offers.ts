import { sql } from './connection';
import { activity, DEFAULT_ACTOR } from './activity';
import { buildSet, isArchived, toEnum, toNumber, toRequiredNumber, toRequiredText, toText } from './crm-rows';
import { newPublicId } from '../services/crm-identity';
import {
  OFFER_AVAILABILITY,
  OFFER_STATUSES,
  type DealerOffer,
  type OfferAvailability,
  type OfferStatus,
} from '../services/crm-types';

/** Engine-portable "now" (`datetime('now')` on SQLite, `now()` on Postgres). */
const NOW = sql.nowExpr;

/**
 * A dealer's offer of a specific physical vehicle (C27-C29).
 *
 * Two rules shape this file:
 *
 *  - **An offer keeps its own truth.** Price, availability, verification time
 *    and photos belong to the offer, so changing one dealer's offer cannot
 *    touch another's. Every change writes an event, and price/availability are
 *    never overwritten silently.
 *  - **History accumulates.** A price change or a re-offer leaves the previous
 *    row intact: `superseded_by_id` chains the new row to the old one, and a
 *    withdrawal moves the row to `withdrawn` rather than deleting it. The
 *    partial unique index permits exactly one `active` row per (dealer, unit),
 *    which is what makes "withdraw first" an explicit step instead of an
 *    ambiguous second live offer.
 *
 * An offer is internal: `asking_price` is what the dealer asked, never a public
 * price, and nothing here is returned by a public route.
 */

interface Row {
  id: number;
  public_id: string;
  dealer_id: number;
  physical_vehicle_id: number;
  asking_price: number | null;
  currency: string | null;
  availability: string | null;
  source_url: string | null;
  reference_url: string | null;
  notes: string | null;
  verified_at: string | null;
  verified_by: string | null;
  status: string | null;
  superseded_by_id: number | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

function parse(row: Row): DealerOffer {
  return {
    id: toRequiredNumber(row.id),
    publicId: toRequiredText(row.public_id),
    dealerId: toRequiredNumber(row.dealer_id),
    physicalVehicleId: toRequiredNumber(row.physical_vehicle_id),
    askingPrice: toNumber(row.asking_price),
    currency: toRequiredText(row.currency, 'RWF'),
    availability: toEnum(row.availability, OFFER_AVAILABILITY, 'unknown'),
    sourceUrl: toText(row.source_url),
    referenceUrl: toText(row.reference_url),
    notes: toText(row.notes),
    verifiedAt: toText(row.verified_at),
    verifiedBy: toText(row.verified_by),
    status: toEnum(row.status, OFFER_STATUSES, 'draft'),
    supersededById: toNumber(row.superseded_by_id),
    archivedAt: toText(row.archived_at),
    createdAt: toRequiredText(row.created_at),
    updatedAt: toRequiredText(row.updated_at),
  };
}

const WRITABLE = {
  asking_price: true,
  currency: true,
  source_url: true,
  reference_url: true,
  notes: true,
} as const;

export interface OfferInput {
  dealerId: number;
  physicalVehicleId: number;
  askingPrice?: number | null;
  currency?: string;
  availability?: OfferAvailability;
  sourceUrl?: string | null;
  referenceUrl?: string | null;
  notes?: string | null;
  status?: OfferStatus;
}

export interface OfferQuery {
  dealerId?: number;
  physicalVehicleId?: number;
  status?: OfferStatus;
  availability?: OfferAvailability;
  /** Only offers whose `verified_at` is older than this many days (staleness, OD-6). */
  staleBeforeDays?: number;
  includeArchived?: boolean;
  limit?: number;
}

/**
 * Default staleness window in days (OD-6). A representative offer verified longer
 * ago than this is treated as stale and blocks publication (§6.5).
 */
export const DEFAULT_STALE_AFTER_DAYS = 30;

export const dealerOffers = {
  /**
   * Creates an offer. Refusing a second `active` offer for the same (dealer,
   * unit) is **not** done here — it is enforced by the partial unique index, so
   * this method lets the database rule stand rather than duplicating it in code
   * where the two could drift.
   */
  async create(input: OfferInput, actor = DEFAULT_ACTOR): Promise<DealerOffer> {
    const publicId = newPublicId('off');
    const id = await sql.insert(
      `INSERT INTO dealer_offers
         (public_id, dealer_id, physical_vehicle_id, asking_price, currency, availability,
          source_url, reference_url, notes, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        publicId,
        input.dealerId,
        input.physicalVehicleId,
        input.askingPrice ?? null,
        input.currency ?? 'RWF',
        input.availability ?? 'unknown',
        input.sourceUrl ?? null,
        input.referenceUrl ?? null,
        input.notes ?? null,
        input.status ?? 'draft',
      ]
    );

    await activity.log({
      subjectType: 'dealer_offer',
      subjectId: id,
      actor,
      action: 'dealer_offer_created',
      toState: input.status ?? 'draft',
      detail: {
        dealerId: input.dealerId,
        physicalVehicleId: input.physicalVehicleId,
        askingPrice: input.askingPrice ?? null,
        currency: input.currency ?? 'RWF',
      },
    });

    const created = await this.get(id);
    if (!created) throw new Error('dealer offer was not persisted');
    return created;
  },

  async get(id: number): Promise<DealerOffer | null> {
    const row = await sql.get<Row>('SELECT * FROM dealer_offers WHERE id = ?', [id]);
    return row ? parse(row) : null;
  },

  async findByPublicId(publicId: string): Promise<DealerOffer | null> {
    const row = await sql.get<Row>('SELECT * FROM dealer_offers WHERE public_id = ?', [publicId]);
    return row ? parse(row) : null;
  },

  async list(query: OfferQuery = {}): Promise<DealerOffer[]> {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (!query.includeArchived) where.push('archived_at IS NULL');
    if (query.dealerId !== undefined) {
      where.push('dealer_id = ?');
      params.push(query.dealerId);
    }
    if (query.physicalVehicleId !== undefined) {
      where.push('physical_vehicle_id = ?');
      params.push(query.physicalVehicleId);
    }
    if (query.status) {
      where.push('status = ?');
      params.push(query.status);
    }
    if (query.availability) {
      where.push('availability = ?');
      params.push(query.availability);
    }
    if (query.staleBeforeDays !== undefined) {
      // `verified_at IS NULL` counts as stale: never verified is never fresh.
      // The cutoff is computed here rather than with SQLite's `datetime('now', ?)`
      // interval modifier, which Postgres does not have. Both engines store the
      // timestamp as `YYYY-MM-DD HH:MM:SS`, so a text comparison is portable.
      const days = Math.max(0, Math.floor(query.staleBeforeDays));
      const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 19)
        .replace('T', ' ');
      where.push('(verified_at IS NULL OR verified_at < ?)');
      params.push(cutoff);
    }

    params.push(capLimit(query.limit));
    const rows = await sql.all<Row>(
      `SELECT * FROM dealer_offers
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY id DESC
        LIMIT ?`,
      params
    );
    return rows.map(parse);
  },

  async forDealer(dealerId: number): Promise<DealerOffer[]> {
    return this.list({ dealerId });
  },

  async forVehicle(physicalVehicleId: number): Promise<DealerOffer[]> {
    return this.list({ physicalVehicleId });
  },

  /** The single active offer for a (dealer, unit) pair, if there is one. */
  async activeFor(dealerId: number, physicalVehicleId: number): Promise<DealerOffer | null> {
    const row = await sql.get<Row>(
      "SELECT * FROM dealer_offers WHERE dealer_id = ? AND physical_vehicle_id = ? AND status = 'active'",
      [dealerId, physicalVehicleId]
    );
    return row ? parse(row) : null;
  },

  /** Edits the non-transitional fields. Price and availability have their own methods. */
  async update(id: number, patch: Partial<OfferInput>, actor = DEFAULT_ACTOR): Promise<DealerOffer | null> {
    const current = await this.get(id);
    if (!current) return null;

    const columns = Object.fromEntries(Object.keys(WRITABLE).map((k) => [k, true])) as Record<string, true>;
    const snake: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      const col = key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
      snake[col] = value;
    }
    // These have dedicated methods so their transitions are always logged with
    // a from/to pair rather than folded into a generic update.
    delete snake.asking_price;
    delete snake.availability;
    delete snake.status;

    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const key of Object.keys(snake)) {
      before[key] = (current as unknown as Record<string, unknown>)[toCamel(key)] ?? null;
      after[key] = snake[key];
    }

    const { sql: setSql, values } = buildSet(snake, columns);
    if (!setSql) return current;

    await sql.run(`UPDATE dealer_offers SET ${setSql}, updated_at = ${NOW} WHERE id = ?`, [...values, id]);
    await activity.log({
      subjectType: 'dealer_offer',
      subjectId: id,
      actor,
      action: 'dealer_offer_updated',
      detail: { before, after },
    });

    return this.get(id);
  },

  /**
   * Changes the asking price, recording before and after.
   *
   * Never silent: the previous price is written into `detail_json` so any past
   * price can be reconstructed by replaying the offer's events (§7.2). Passing a
   * value equal to the current one is a no-op rather than a misleading event.
   */
  async setPrice(id: number, askingPrice: number | null, actor = DEFAULT_ACTOR): Promise<DealerOffer | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (current.askingPrice === askingPrice) return current;

    await sql.run(
      `UPDATE dealer_offers SET asking_price = ?, updated_at = ${NOW} WHERE id = ?`,
      [askingPrice, id]
    );
    await activity.log({
      subjectType: 'dealer_offer',
      subjectId: id,
      actor,
      action: 'offer_price_changed',
      detail: { from: current.askingPrice, to: askingPrice, currency: current.currency },
    });

    return this.get(id);
  },

  async setAvailability(
    id: number,
    availability: OfferAvailability,
    actor = DEFAULT_ACTOR
  ): Promise<DealerOffer | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (current.availability === availability) return current;

    await sql.run(
      `UPDATE dealer_offers SET availability = ?, updated_at = ${NOW} WHERE id = ?`,
      [availability, id]
    );
    await activity.log({
      subjectType: 'dealer_offer',
      subjectId: id,
      actor,
      action: 'offer_availability_changed',
      fromState: current.availability,
      toState: availability,
    });

    return this.get(id);
  },

  /** Records that an admin confirmed the offer with the dealer, stamping `verified_at`. */
  async verify(id: number, actor = DEFAULT_ACTOR): Promise<DealerOffer | null> {
    const current = await this.get(id);
    if (!current) return null;

    await sql.run(
      `UPDATE dealer_offers SET verified_at = ${NOW}, verified_by = ?, updated_at = ${NOW} WHERE id = ?`,
      [actor, id]
    );
    await activity.log({
      subjectType: 'dealer_offer',
      subjectId: id,
      actor,
      action: 'offer_verified',
      detail: { previousVerifiedAt: current.verifiedAt },
    });

    return this.get(id);
  },

  /**
   * Moves an offer to `active`.
   *
   * If another active offer already exists for the same (dealer, unit), the
   * partial unique index refuses this and the error surfaces — the plan wants
   * that decision to be explicit (withdraw first) rather than silently resolved
   * (§5.4). The admin layer must present it as "withdraw the current offer
   * first", not as a raw SQL error.
   */
  async activate(id: number, actor = DEFAULT_ACTOR): Promise<DealerOffer | null> {
    return this.transition(id, 'active', actor);
  },

  /**
   * Withdraws an offer, optionally setting the availability to `withdrawn`.
   *
   * The row is kept: it stays readable, frees the active slot for a future
   * offer, and keeps its price/verification history. `supersededById` may be
   * supplied when a replacement offer is created.
   */
  async withdraw(
    id: number,
    options: { reason?: string | null; supersededById?: number | null } = {},
    actor = DEFAULT_ACTOR
  ): Promise<DealerOffer | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (current.status === 'withdrawn') return current;

    await sql.run(
      `UPDATE dealer_offers
          SET status = 'withdrawn', availability = 'withdrawn', superseded_by_id = ?, updated_at = ${NOW}
        WHERE id = ?`,
      [options.supersededById ?? current.supersededById, id]
    );
    await activity.log({
      subjectType: 'dealer_offer',
      subjectId: id,
      actor,
      action: 'offer_withdrawn',
      fromState: current.status,
      toState: 'withdrawn',
      detail: { reason: options.reason ?? null, supersededById: options.supersededById ?? null },
    });

    return this.get(id);
  },

  /**
   * Archives an offer. Terminal for the row; a re-offer creates a new row
   * chained by `superseded_by_id`, preserving history (§7.2).
   */
  async archive(id: number, reason: string | null = null, actor = DEFAULT_ACTOR): Promise<DealerOffer | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (current.status === 'archived') return current;

    await sql.run(
      `UPDATE dealer_offers SET status = 'archived', archived_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`,
      [id]
    );
    await activity.log({
      subjectType: 'dealer_offer',
      subjectId: id,
      actor,
      action: 'offer_archived',
      fromState: current.status,
      toState: 'archived',
      detail: { reason },
    });

    return this.get(id);
  },

  /** Generic status transition, so any status change is logged in one place. */
  async transition(id: number, status: OfferStatus, actor = DEFAULT_ACTOR): Promise<DealerOffer | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (current.status === status) return current;

    await sql.run(`UPDATE dealer_offers SET status = ?, updated_at = ${NOW} WHERE id = ?`, [status, id]);
    await activity.log({
      subjectType: 'dealer_offer',
      subjectId: id,
      actor,
      action: 'dealer_offer_updated',
      fromState: current.status,
      toState: status,
      detail: { field: 'status' },
    });

    return this.get(id);
  },

  /**
   * Whether an offer is fresh for public use (§6.5).
   *
   * Fresh means `active`, availability `confirmed`, and `verified_at` within the
   * window. Staleness is derived here and **never stored as a status** (C31).
   */
  isFresh(offer: DealerOffer, staleAfterDays = DEFAULT_STALE_AFTER_DAYS): boolean {
    if (offer.status !== 'active') return false;
    if (offer.availability !== 'confirmed') return false;
    if (!offer.verifiedAt) return false;
    const verified = Date.parse(offer.verifiedAt.replace(' ', 'T') + 'Z');
    if (!Number.isFinite(verified)) return false;
    const ageMs = Date.now() - verified;
    return ageMs <= staleAfterDays * 24 * 60 * 60 * 1000;
  },

  /** Offers that are past the freshness window, for the admin "needs attention" view. */
  async stale(staleAfterDays = DEFAULT_STALE_AFTER_DAYS): Promise<DealerOffer[]> {
    return this.list({ staleBeforeDays: staleAfterDays });
  },

  async count(): Promise<number> {
    const row = await sql.get<{ n: number }>("SELECT COUNT(*) AS n FROM dealer_offers WHERE archived_at IS NULL");
    return toRequiredNumber(row?.n);
  },
};

function toCamel(key: string): string {
  return key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

function capLimit(limit?: number): number {
  if (!limit || !Number.isFinite(limit) || limit <= 0) return 500;
  return Math.min(Math.floor(limit), 500);
}

export const OFFER_WRITABLE_FIELDS = Object.keys(WRITABLE);

/** True when a photo may never leave internal use unless explicitly chosen (C6). */
export function isInternalOnly(offer: DealerOffer): boolean {
  return offer.status !== 'active' || offer.availability !== 'confirmed';
}

export { isArchived };
