import { sql } from './connection';
import { activity, DEFAULT_ACTOR } from './activity';
import { buildSet, isArchived, toNumber, toRequiredNumber, toRequiredText, toEnum, toText } from './crm-rows';
import { newPublicId, normalizeName } from '../services/crm-identity';
import { DEALER_STATUSES, type Dealer, type DealerStatus } from '../services/crm-types';

/** Engine-portable "now" (`datetime('now')` on SQLite, `now()` on Postgres). */
const NOW = sql.nowExpr;

/**
 * Dealers (C1, C4, C27).
 *
 * A dealer is an internal record of who offers a vehicle. Dealers **do not log
 * in** (C1) and nothing about them is public (C4): name, contacts and notes are
 * read only behind the admin gate. This repository never writes a public shape.
 *
 * Nothing is hard-deleted: "removing" a dealer means `status='inactive'` with
 * `archived_at` set, so their offers and the whole audit trail survive (§7.6).
 */

interface Row {
  id: number;
  public_id: string;
  name: string;
  legal_name: string | null;
  phone: string | null;
  email: string | null;
  whatsapp: string | null;
  location: string | null;
  city: string | null;
  country: string | null;
  supported_vehicle_types: string | null;
  status: string | null;
  notes: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

function parse(row: Row): Dealer {
  return {
    id: toRequiredNumber(row.id),
    publicId: toRequiredText(row.public_id),
    name: toRequiredText(row.name),
    legalName: toText(row.legal_name),
    phone: toText(row.phone),
    email: toText(row.email),
    whatsapp: toText(row.whatsapp),
    location: toText(row.location),
    city: toText(row.city),
    country: toRequiredText(row.country, 'RW'),
    supportedVehicleTypes: toText(row.supported_vehicle_types),
    status: toEnum(row.status, DEALER_STATUSES, 'prospect'),
    notes: toText(row.notes),
    archivedAt: toText(row.archived_at),
    createdAt: toRequiredText(row.created_at),
    updatedAt: toRequiredText(row.updated_at),
  };
}

/** Columns a caller may set. Anything not listed is rejected by the route layer. */
const WRITABLE = {
  name: true,
  legal_name: true,
  phone: true,
  email: true,
  whatsapp: true,
  location: true,
  city: true,
  country: true,
  supported_vehicle_types: true,
  status: true,
  notes: true,
} as const;

export interface DealerInput {
  name: string;
  legalName?: string | null;
  phone?: string | null;
  email?: string | null;
  whatsapp?: string | null;
  location?: string | null;
  city?: string | null;
  country?: string | null;
  supportedVehicleTypes?: string | null;
  status?: DealerStatus;
  notes?: string | null;
}

export interface DealerQuery {
  status?: DealerStatus;
  /** Include archived dealers. Default false — archived means "not in the list". */
  includeArchived?: boolean;
  limit?: number;
}

export const dealers = {
  async create(input: DealerInput, actor = DEFAULT_ACTOR): Promise<Dealer> {
    const publicId = newPublicId('dlr');
    const id = await sql.insert(
      `INSERT INTO dealers
         (public_id, name, legal_name, phone, email, whatsapp, location, city, country,
          supported_vehicle_types, status, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        publicId,
        input.name,
        input.legalName ?? null,
        input.phone ?? null,
        input.email ?? null,
        input.whatsapp ?? null,
        input.location ?? null,
        input.city ?? null,
        input.country ?? 'RW',
        input.supportedVehicleTypes ?? null,
        input.status ?? 'prospect',
        input.notes ?? null,
      ]
    );

    await activity.log({
      subjectType: 'dealer',
      subjectId: id,
      actor,
      action: 'dealer_created',
      toState: input.status ?? 'prospect',
      detail: { name: input.name },
    });

    const created = await this.get(id);
    if (!created) throw new Error('dealer was not persisted');
    return created;
  },

  async get(id: number): Promise<Dealer | null> {
    const row = await sql.get<Row>('SELECT * FROM dealers WHERE id = ?', [id]);
    return row ? parse(row) : null;
  },

  /**
   * Dealers whose name normalises to the same value as `name` (plan §7.1).
   *
   * **Suggests only, never blocks and never merges.** The create form shows
   * these beside the name field so a human can recognise a dealer they already
   * have; the create itself proceeds regardless. This mirrors
   * `vehicleModels.candidates` and is the dealer half of "prevent accidental
   * duplicate records where appropriate" (C24–C26).
   *
   * `excludeId` lets the edit form ignore the record being edited. Archived
   * dealers are included: re-adding a dealer you archived is exactly the kind of
   * near-duplicate this warning exists to surface.
   */
  async candidates(name: string, options: { excludeId?: number | null; limit?: number } = {}): Promise<Dealer[]> {
    const key = normalizeName(name);
    if (!key) return [];

    // A bounded scan with the comparison done in JS: dealers carry no stored
    // name_key column, and adding one is a schema change this feature does not
    // need. `sql.all` caps at the limit, so the scan is bounded either way.
    const rows = await sql.all<Row>('SELECT * FROM dealers ORDER BY name ASC, id ASC LIMIT ?', [
      capLimit(options.limit ?? 500),
    ]);

    return rows
      .map(parse)
      .filter((dealer) => dealer.id !== options.excludeId && normalizeName(dealer.name) === key);
  },

  async findByPublicId(publicId: string): Promise<Dealer | null> {
    const row = await sql.get<Row>('SELECT * FROM dealers WHERE public_id = ?', [publicId]);
    return row ? parse(row) : null;
  },

  async list(query: DealerQuery = {}): Promise<Dealer[]> {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (!query.includeArchived) where.push('archived_at IS NULL');
    if (query.status) {
      where.push('status = ?');
      params.push(query.status);
    }

    params.push(capLimit(query.limit));
    const rows = await sql.all<Row>(
      `SELECT * FROM dealers
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY name ASC, id ASC
        LIMIT ?`,
      params
    );
    return rows.map(parse);
  },

  /** Edits fields without touching status, which has its own transition method. */
  async update(id: number, patch: Partial<DealerInput>, actor = DEFAULT_ACTOR): Promise<Dealer | null> {
    const current = await this.get(id);
    if (!current) return null;

    const columns = Object.fromEntries(Object.keys(WRITABLE).map((k) => [k, true])) as Record<string, true>;
    const snake: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      const col = key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
      snake[col] = value;
    }
    // Status changes go through setStatus so the transition is always logged.
    delete snake.status;

    const { sql: setSql, values } = buildSet(snake, columns);
    if (!setSql) return current;

    // Compare against the values actually stored, so `detail` is an honest
    // before/after rather than a restatement of the request.
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const key of Object.keys(snake)) {
      const field = key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
      before[field] = beforeValue(current, field);
      after[field] = snake[key];
    }

    await sql.run(`UPDATE dealers SET ${setSql}, updated_at = ${NOW} WHERE id = ?`, [...values, id]);

    await activity.log({
      subjectType: 'dealer',
      subjectId: id,
      actor,
      action: 'dealer_updated',
      detail: { before, after },
    });

    return this.get(id);
  },

  /** The only path that changes status, so every change is logged (plan §7.2 spirit). */
  async setStatus(id: number, status: DealerStatus, actor = DEFAULT_ACTOR): Promise<Dealer | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (current.status === status) return current;

    await sql.run(`UPDATE dealers SET status = ?, updated_at = ${NOW} WHERE id = ?`, [status, id]);
    await activity.log({
      subjectType: 'dealer',
      subjectId: id,
      actor,
      action: 'dealer_status_changed',
      fromState: current.status,
      toState: status,
    });

    return this.get(id);
  },

  /**
   * Archives a dealer: `status='inactive'` plus `archived_at`.
   *
   * Not a delete. The dealer's offers and every activity event remain readable,
   * which is what §7.6 requires and what keeps an audit trail meaningful.
   */
  async archive(id: number, reason: string | null = null, actor = DEFAULT_ACTOR): Promise<Dealer | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (isArchived(current.archivedAt)) return current;

    await sql.run(
      `UPDATE dealers SET status = 'inactive', archived_at = ${NOW}, updated_at = ${NOW}
        WHERE id = ?`,
      [id]
    );
    await activity.log({
      subjectType: 'dealer',
      subjectId: id,
      actor,
      action: 'dealer_status_changed',
      fromState: current.status,
      toState: 'inactive',
      detail: { archived: true, reason },
    });

    return this.get(id);
  },

  async count(): Promise<number> {
    const row = await sql.get<{ n: number }>('SELECT COUNT(*) AS n FROM dealers WHERE archived_at IS NULL');
    return toRequiredNumber(row?.n);
  },
};

function beforeValue(dealer: Dealer, field: string): unknown {
  return (dealer as unknown as Record<string, unknown>)[field] ?? null;
}

function capLimit(limit?: number): number {
  if (!limit || !Number.isFinite(limit) || limit <= 0) return 500;
  return Math.min(Math.floor(limit), 500);
}

/** Exposed for the route layer's allow-list, so the two cannot drift. */
export const DEALER_WRITABLE_FIELDS = Object.keys(WRITABLE);

/** Reads a numeric id defensively; `NaN` and non-integers become 0 (never a hit). */
export function idOf(value: unknown): number {
  const n = toNumber(value);
  return n !== null && Number.isInteger(n) && n > 0 ? n : 0;
}
