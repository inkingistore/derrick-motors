import { sql } from './connection';
import { customerConsentEvents } from './customer-consent-events';
import { activity, DEFAULT_ACTOR } from './activity';
import { leads } from './leads';
import { buildSet, isArchived, toNumber, toRequiredNumber, toRequiredText, toEnum, toText } from './crm-rows';
import { newPublicId, normalizeName } from '../services/crm-identity';
import { ValidationError } from '../services/crm-validation';
import { whatsappPhoneVariants } from '../lib/whatsapp-phone';
import {
  CUSTOMER_SOURCES,
  CUSTOMER_STATUSES,
  type CustomerSource,
  type Customer,
  type CustomerLeadLink,
  type CustomerSettableStatus,
  type CustomerStatus,
} from '../services/customer-types';

/**
 * SQL expression for "now" — `datetime('now')` on SQLite,
 * `to_char(now(), …)` on Postgres. Interpolated rather than written as
 * `datetime('now')` so the repository is engine-portable: the DDL translator in
 * `driver.ts` only rewrites DDL, never DML (the portable pattern `charging.ts`
 * and `discovery.ts` already use).
 */
const NOW = sql.nowExpr;

/**
 * Customers — the canonical customer profile (owner decision: Option A).
 *
 * The rule this file exists to keep straight, and the reason it does not look
 * like the other repositories in one respect:
 *
 *  - **A Customer is its own record; a Lead is an original inquiry.** The owner
 *    made the Customer canonical, but the existing `leads` rows stay exactly as
 *    they are — this repository **never writes, rewrites, migrates or merges a
 *    lead**. It only records *links* in `customer_leads`, and the link is
 *    additive and reversible (unlinking deletes the join row, never the lead).
 *  - **Identity is suggested, never assumed.** `create` returns any existing
 *    customers whose normalised name matches, so the caller can warn. It never
 *    merges, and never refuses on a name alone — two people may share a name
 *    (C24-C26).
 *  - **Nothing is hard-deleted.** Archiving is `status='archived'` plus
 *    `archived_at`; every change is appended to `activity_events` (one log for
 *    the whole CRM, extended with a `customer` subject rather than a second log).
 */

interface Row {
  id: number;
  public_id: string;
  name: string;
  phone: string | null;
  email: string | null;
  whatsapp: string | null;
  location: string | null;
  city: string | null;
  country: string | null;
  company: string | null;
  source_type: string | null;
  source_review_status: string | null;
  source_approved_by: string | null;
  source_approved_at: string | null;
  showroom_help_required: number | null;
  showroom_help_approved_by: string | null;
  showroom_help_approved_at: string | null;
  source_name: string | null;
  referrer_name: string | null;
  referrer_phone: string | null;
  original_source_seller_employee_id: number | null;
  current_relationship_owner_employee_id: number | null;
  vehicle_interest: string | null;
  budget_min: number | null;
  budget_max: number | null;
  status: string | null;
  notes: string | null;
  name_key: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

interface LinkRow {
  id: number;
  customer_id: number;
  lead_id: number;
  linked_at: string;
  linked_by: string;
}

function parse(row: Row): Customer {
  return {
    id: toRequiredNumber(row.id),
    publicId: toRequiredText(row.public_id),
    name: toRequiredText(row.name),
    phone: toText(row.phone),
    email: toText(row.email),
    whatsapp: toText(row.whatsapp),
    location: toText(row.location),
    city: toText(row.city),
    country: toRequiredText(row.country, 'RW'),
    company: toText(row.company),
    sourceType: toEnum(row.source_type, CUSTOMER_SOURCES, 'unknown'),
    sourceReviewStatus: toEnum(row.source_review_status, ['pending', 'approved', 'rejected'] as const, 'pending'),
    sourceApprovedBy: toText(row.source_approved_by),
    sourceApprovedAt: toText(row.source_approved_at),
    showroomHelpRequired: Number(row.showroom_help_required || 0) === 1,
    showroomHelpApprovedBy: toText(row.showroom_help_approved_by),
    showroomHelpApprovedAt: toText(row.showroom_help_approved_at),
    sourceName: toText(row.source_name),
    referrerName: toText(row.referrer_name),
    referrerPhone: toText(row.referrer_phone),
    originalSourceSellerEmployeeId: toNumber(row.original_source_seller_employee_id),
    currentRelationshipOwnerEmployeeId: toNumber(row.current_relationship_owner_employee_id),
    vehicleInterest: toText(row.vehicle_interest),
    budgetMin: toNumber(row.budget_min),
    budgetMax: toNumber(row.budget_max),
    status: toEnum(row.status, CUSTOMER_STATUSES, 'active'),
    notes: toText(row.notes),
    nameKey: toText(row.name_key) ?? '',
    archivedAt: toText(row.archived_at),
    createdAt: toRequiredText(row.created_at),
    updatedAt: toRequiredText(row.updated_at),
  };
}

function parseLink(row: LinkRow): CustomerLeadLink {
  return {
    id: toRequiredNumber(row.id),
    customerId: toRequiredNumber(row.customer_id),
    leadId: toRequiredNumber(row.lead_id),
    linkedAt: toRequiredText(row.linked_at),
    linkedBy: toRequiredText(row.linked_by, DEFAULT_ACTOR),
  };
}

/** Columns a caller may set. Anything not listed is rejected by the route layer. */
const WRITABLE = {
  name: true,
  phone: true,
  email: true,
  whatsapp: true,
  location: true,
  city: true,
  country: true,
  company: true,
  sourceType: true,
  sourceName: true,
  referrerName: true,
  referrerPhone: true,
  vehicleInterest: true,
  budgetMin: true,
  budgetMax: true,
  notes: true,
} as const;

export interface CustomerInput {
  name: string;
  phone?: string | null;
  email?: string | null;
  whatsapp?: string | null;
  location?: string | null;
  city?: string | null;
  country?: string | null;
  company?: string | null;
  sourceType?: CustomerSource | null;
  sourceName?: string | null;
  referrerName?: string | null;
  referrerPhone?: string | null;
  /** Only an explicit, authorized attribution; never inferred from creator/assignment. */
  originalSourceSellerEmployeeId?: number | null;
  currentRelationshipOwnerEmployeeId?: number | null;
  vehicleInterest?: string | null;
  budgetMin?: number | null;
  budgetMax?: number | null;
  status?: CustomerSettableStatus;
  notes?: string | null;
}

export interface CustomerQuery {
  /** Free-text: matches name, phone or email. */
  search?: string;
  status?: CustomerStatus;
  includeArchived?: boolean;
  /** Restrict results to customers with a current assignment to this employee. */
  assignedEmployeeId?: number;
  limit?: number;
}

export const customers = {
  /**
   * Creates a Customer.
   *
   * Returns the new record. Duplicate **suggestion** lives in `candidates()` and
   * is the caller's job: this method never refuses a create on a name match, and
   * never merges, because a shared name is not proof of identity.
   */
  async create(input: CustomerInput, actor = DEFAULT_ACTOR): Promise<Customer> {
    const publicId = newPublicId('cus');
    const status = input.status ?? 'active';

    const id = await sql.insert(
      `INSERT INTO customers
         (public_id, name, phone, email, whatsapp, location, city, country, company,
          source_type, source_name, referrer_name, referrer_phone,
          original_source_seller_employee_id, current_relationship_owner_employee_id,
          vehicle_interest, budget_min, budget_max,
          status, notes, name_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        publicId,
        input.name,
        input.phone ?? null,
        input.email ?? null,
        input.whatsapp ?? null,
        input.location ?? null,
        input.city ?? null,
        input.country ?? 'RW',
        input.company ?? null,
        input.sourceType ?? 'unknown',
        input.sourceName ?? null,
        input.referrerName ?? null,
        input.referrerPhone ?? null,
        input.originalSourceSellerEmployeeId ?? null,
        input.currentRelationshipOwnerEmployeeId ?? null,
        input.vehicleInterest ?? null,
        input.budgetMin ?? null,
        input.budgetMax ?? null,
        status,
        input.notes ?? null,
        normalizeName(input.name),
      ]
    );

    await activity.log({
      subjectType: 'customer',
      subjectId: id,
      actor,
      action: 'customer_created',
      toState: status,
      detail: { name: input.name },
    });

    const created = await this.get(id);
    if (!created) throw new Error('customer was not persisted');
    return created;
  },

  async get(id: number): Promise<Customer | null> {
    const row = await sql.get<Row>('SELECT * FROM customers WHERE id = ?', [id]);
    return row ? parse(row) : null;
  },

  async findByPublicId(publicId: string): Promise<Customer | null> {
    const row = await sql.get<Row>('SELECT * FROM customers WHERE public_id = ?', [publicId]);
    return row ? parse(row) : null;
  },

  async findByWhatsAppPhone(phone: string): Promise<Customer | null> {
    const variants = whatsappPhoneVariants(phone);
    if (!variants.length) return null;
    const placeholders = variants.map(() => '?').join(',');
    const compact = (column: string) => `replace(replace(replace(replace(replace(replace(coalesce(${column},''),'+',''),' ',''),'-',''),'(',''),')',''),'.','')`;
    const row = await sql.get<Row>(
      `SELECT * FROM customers WHERE ${compact('phone')} IN (${placeholders}) OR ${compact('whatsapp')} IN (${placeholders}) ORDER BY id DESC LIMIT 1`,
      [...variants, ...variants],
    );
    return row ? parse(row) : null;
  },

  /**
   * Assigns the immutable original source seller. Explicit and owner-authorized
   * only: NULL stays unattributed and is never inferred from creation, assignment
   * history or activity events. A second assignment is rejected unless it is the
   * same value, so operational transfers can never rewrite original source.
   */
  async setOriginalSourceSeller(id: number, employeeId: number, actor = DEFAULT_ACTOR): Promise<Customer | null> {
    if (!Number.isSafeInteger(employeeId) || employeeId <= 0) throw new Error('INVALID_SOURCE_SELLER');
    const current = await this.get(id);
    if (!current) return null;
    if (current.originalSourceSellerEmployeeId !== null) {
      if (current.originalSourceSellerEmployeeId === employeeId) return current;
      throw new Error('ORIGINAL_SOURCE_SELLER_IMMUTABLE');
    }
    await sql.run(`UPDATE customers SET original_source_seller_employee_id=?, updated_at=${NOW} WHERE id=? AND original_source_seller_employee_id IS NULL`, [employeeId, id]);
    await activity.log({
      subjectType: 'customer', subjectId: id, actor,
      action: 'customer_original_source_seller_assigned',
      toState: String(employeeId), detail: { immutable: true },
    });
    return this.get(id);
  },

  /** Operational follow-up owner only; never changes original source or commission. */
  async setCurrentRelationshipOwner(id: number, employeeId: number | null, actor = DEFAULT_ACTOR): Promise<Customer | null> {
    if (employeeId !== null && (!Number.isSafeInteger(employeeId) || employeeId <= 0)) throw new Error('INVALID_RELATIONSHIP_OWNER');
    const current = await this.get(id);
    if (!current) return null;
    if (current.currentRelationshipOwnerEmployeeId === employeeId) return current;
    await sql.run(`UPDATE customers SET current_relationship_owner_employee_id=?, updated_at=${NOW} WHERE id=?`, [employeeId, id]);
    await activity.log({
      subjectType: 'customer', subjectId: id, actor,
      action: 'customer_relationship_owner_changed',
      fromState: current.currentRelationshipOwnerEmployeeId === null ? null : String(current.currentRelationshipOwnerEmployeeId),
      toState: employeeId === null ? null : String(employeeId),
      detail: { originalSourceSellerEmployeeId: current.originalSourceSellerEmployeeId },
    });
    return this.get(id);
  },

  /**
   * Near-duplicate customers for a create/edit form.
   *
   * **Suggests only, never blocks and never merges.** Two matching criteria are
   * used, both conservative:
   *
   *  - **Normalised name equality** — the same criterion `dealers.candidates`
   *    and `vehicleModels.candidates` use. A shared name is common and proves
   *    nothing on its own.
   *  - **Exact phone equality**, when a phone is supplied. A phone number is the
   *    most reliable identifier available without inventing a normalisation
   *    policy, so an exact match is worth showing even when the name differs
   *    ("Alice" vs "A. Uwase").
   *
   * Neither is a constraint: `create()` still proceeds, and nothing here merges
   * people (C24-C26). The comparison for phone is exact string equality on the
   * stored value — no digit-stripping or country-code folding, because that is a
   * business rule this foundation does not decide.
   *
   * Archived customers are included: re-adding someone you archived is exactly
   * the near-duplicate this warning exists to surface.
   */
  async candidates(
    name: string,
    options: { excludeId?: number | null; phone?: string | null; limit?: number } = {}
  ): Promise<Customer[]> {
    const key = normalizeName(name);
    const phone = typeof options.phone === 'string' && options.phone.trim() ? options.phone.trim() : null;
    if (!key && !phone) return [];

    const where: string[] = [];
    const params: string[] = [];
    if (key) {
      where.push('name_key = ?');
      params.push(key);
    }
    if (phone) {
      where.push('phone = ?');
      params.push(phone);
    }

    const rows = await sql.all<Row>(
      `SELECT * FROM customers
        WHERE ${where.join(' OR ')}
        ORDER BY name ASC, id ASC
        LIMIT ?`,
      [...params, capLimit(options.limit ?? 50)]
    );

    return rows.map(parse).filter((customer) => customer.id !== options.excludeId);
  },

  /**
   * Lists customers, optionally filtered. Excludes archived by default, because
   * "archived" means "not in the working list".
   */
  async list(query: CustomerQuery = {}): Promise<Customer[]> {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (!query.includeArchived) where.push('archived_at IS NULL');
    if (query.assignedEmployeeId) {
      where.push('EXISTS (SELECT 1 FROM customer_assignments ca WHERE ca.customer_id = customers.id AND ca.employee_id = ? AND ca.ended_at IS NULL)');
      params.push(query.assignedEmployeeId);
    }
    if (query.status) {
      where.push('status = ?');
      params.push(query.status);
    }
    // A bounded LIKE over the three identifying columns. Kept as a filter rather
    // than a full-text index: at admin scale this is one small scan, and it keeps
    // the read path identical to every other repository here.
    if (query.search) {
      const like = `%${query.search.toLowerCase()}%`;
      where.push('(lower(name) LIKE ? OR lower(coalesce(phone, \'\')) LIKE ? OR lower(coalesce(email, \'\')) LIKE ?)');
      params.push(like, like, like);
    }

    params.push(capLimit(query.limit));
    const rows = await sql.all<Row>(
      `SELECT * FROM customers
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY name ASC, id ASC
        LIMIT ?`,
      params
    );
    return rows.map(parse);
  },

  /**
   * Edits permitted fields without touching status, which has its own transition
   * method (so every status change is logged with a from/to pair).
   */
  async update(id: number, patch: Partial<CustomerInput>, actor = DEFAULT_ACTOR): Promise<Customer | null> {
    const current = await this.get(id);
    if (!current) return null;

    const columns = Object.fromEntries(Object.keys(WRITABLE).map((k) => [k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), true])) as Record<string, true>;
    const snake: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      const col = key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
      snake[col] = value;
    }
    delete snake.status;

    // A rename re-normalises the advisory key so the duplicate warning stays
    // truthful about the current name.
    if (snake.name !== undefined && snake.name !== null) {
      snake.name_key = normalizeName(snake.name);
      columns.name_key = true;
    }

    const { sql: setSql, values } = buildSet(snake, columns);
    if (!setSql) return current;

    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const key of Object.keys(snake)) {
      const field = key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
      before[field] = (current as unknown as Record<string, unknown>)[field] ?? null;
      after[field] = snake[key];
    }

    await sql.run(`UPDATE customers SET ${setSql}, updated_at = ${NOW} WHERE id = ?`, [...values, id]);

    await activity.log({
      subjectType: 'customer',
      subjectId: id,
      actor,
      action: 'customer_updated',
      detail: { before, after },
    });

    return this.get(id);
  },

  /** The only path that changes status, so every change is logged. */
  async setStatus(id: number, status: CustomerSettableStatus, actor = DEFAULT_ACTOR): Promise<Customer | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (current.status === status) return current;

    await sql.run(`UPDATE customers SET status = ?, updated_at = ${NOW} WHERE id = ?`, [status, id]);
    await activity.log({
      subjectType: 'customer',
      subjectId: id,
      actor,
      action: 'customer_status_changed',
      fromState: current.status,
      toState: status,
    });

    return this.get(id);
  },

  /**
   * Archives a customer: `status='archived'` plus `archived_at`.
   *
   * Not a delete. The profile, its lead links and every activity event remain
   * readable, which is what §7.6 requires and what keeps the audit trail honest.
   */
  async archive(id: number, reason: string | null = null, actor = DEFAULT_ACTOR): Promise<Customer | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (isArchived(current.archivedAt)) return current;

    await sql.run(
      `UPDATE customers SET status = 'archived', archived_at = ${NOW}, updated_at = ${NOW}
        WHERE id = ?`,
      [id]
    );
    await activity.log({
      subjectType: 'customer',
      subjectId: id,
      actor,
      action: 'customer_archived',
      fromState: current.status,
      toState: 'archived',
      detail: { reason },
    });

    return this.get(id);
  },

  /**
   * Links an existing lead to a customer.
   *
   * Three safety properties, each of which is a requirement of the foundation:
   *
   *  - **The lead must exist.** The id is checked against the live leads store,
   *    because `lead_id` is a soft reference with no foreign key to enforce it.
   *    A caller that links a nonexistent lead gets a clear error instead of a
   *    dangling row.
   *  - **The lead is never modified.** Linking writes only `customer_leads`.
   *  - **A double link is refused, not duplicated.** The unique pair index makes
   *    it impossible, and this method reports the existing link as an error so
   *    the caller learns the lead is already attached.
   *
   * Returns the new link. Throws `ValidationError` for an unknown lead, an
   * unknown customer, or an already-linked pair.
   */
  async linkLead(customerId: number, leadId: number, actor = DEFAULT_ACTOR): Promise<CustomerLeadLink> {
    const customer = await this.get(customerId);
    if (!customer) throw new ValidationError('Customer not found', 'customerId');

    if (!(await leadExists(leadId))) {
      throw new ValidationError(`Lead ${leadId} does not exist`, 'leadId');
    }

    const existing = await sql.get<LinkRow>(
      'SELECT * FROM customer_leads WHERE customer_id = ? AND lead_id = ?',
      [customerId, leadId]
    );
    if (existing) {
      throw new ValidationError(`Lead ${leadId} is already linked to this customer`, 'leadId');
    }

    const id = await sql.insert(
      'INSERT INTO customer_leads (customer_id, lead_id, linked_by) VALUES (?, ?, ?)',
      [customerId, leadId, actor]
    );

    await activity.log({
      subjectType: 'customer',
      subjectId: customerId,
      actor,
      action: 'customer_lead_linked',
      detail: { leadId },
    });

    const row = await sql.get<LinkRow>('SELECT * FROM customer_leads WHERE id = ?', [id]);
    if (!row) throw new Error('customer lead link was not persisted');
    return parseLink(row);
  },

  /**
   * Removes a link. **Additive and reversible**: only the join row is deleted —
   * the lead itself is untouched, and the pair may be linked again later.
   *
   * Returns true when a link was removed, false when there was none.
   */
  async unlinkLead(customerId: number, leadId: number, actor = DEFAULT_ACTOR): Promise<boolean> {
    const existing = await sql.get<LinkRow>(
      'SELECT * FROM customer_leads WHERE customer_id = ? AND lead_id = ?',
      [customerId, leadId]
    );
    if (!existing) return false;

    await sql.run('DELETE FROM customer_leads WHERE customer_id = ? AND lead_id = ?', [customerId, leadId]);

    await activity.log({
      subjectType: 'customer',
      subjectId: customerId,
      actor,
      action: 'customer_lead_unlinked',
      detail: { leadId },
    });

    return true;
  },

  /** The links for one customer, newest first. Soft references only. */
  async links(customerId: number): Promise<CustomerLeadLink[]> {
    const rows = await sql.all<LinkRow>(
      'SELECT * FROM customer_leads WHERE customer_id = ? ORDER BY linked_at DESC, id DESC',
      [customerId]
    );
    return rows.map(parseLink);
  },

  /** Customers a given lead has been linked to. Usually zero or one. */
  async forLead(leadId: number): Promise<Customer[]> {
    const rows = await sql.all<Row>(
      `SELECT c.* FROM customers c
         JOIN customer_leads l ON l.customer_id = c.id
        WHERE l.lead_id = ?
        ORDER BY c.name ASC, c.id ASC`,
      [leadId]
    );
    return rows.map(parse);
  },

  /**
   * The original Lead records linked to a customer, read **as they are**.
   *
   * Fetches the whole leads store and keeps the linked ids, so the returned
   * records are the untouched originals — this path never writes to `leads`.
   * A link whose lead no longer exists simply yields no record (the link row
   * remains, because it is history).
   */
  async linkedLeads(customerId: number) {
    const links = await this.links(customerId);
    if (!links.length) return [];
    const wanted = new Set(links.map((l) => l.leadId));
    const all = await leads.all();
    return all.filter((lead) => wanted.has(lead.id));
  },

  async setWhatsAppOptIn(customerId: number, source: string, actor: string): Promise<void> {
    const now = new Date().toISOString();
    await sql.tx(async () => {
      await sql.run('UPDATE customers SET whatsapp_opt_in=1, whatsapp_opt_in_at=?, whatsapp_opt_in_source=?, whatsapp_opt_out_at=NULL WHERE id=?', [now, source, customerId]);
      const prior = await sql.get<{ id: number }>('SELECT id FROM customer_consent_events WHERE customer_id=? AND action IN (?,?,?) ORDER BY id DESC LIMIT 1', [customerId, 'opt_out', 'opt_in', 'reconsent']);
      const action = prior ? 'reconsent' : 'opt_in';
      await customerConsentEvents.log({ customerId, action, source, actor, note: action === 'reconsent' ? 'Re-consent after prior opt-out' : null });
    });
  },

  async setWhatsAppOptOut(customerId: number, source: string, actor: string, note?: string | null): Promise<void> {
    const now = new Date().toISOString();
    await sql.tx(async () => {
      await sql.run('UPDATE customers SET whatsapp_opt_in=0, whatsapp_opt_out_at=? WHERE id=?', [now, customerId]);
      await customerConsentEvents.log({ customerId, action: 'opt_out', source, actor, note: note ?? null });
    });
  },

  async count(options: { includeArchived?: boolean } = {}): Promise<number> {
    const row = options.includeArchived
      ? await sql.get<{ n: number }>('SELECT COUNT(*) AS n FROM customers')
      : await sql.get<{ n: number }>('SELECT COUNT(*) AS n FROM customers WHERE archived_at IS NULL');
    return toRequiredNumber(row?.n);
  },
};

/**
 * Whether a lead id exists in the JSON-document leads store.
 *
 * Reads through `leads.all()` rather than raw SQL, because `leads` has no
 * relational identity column to query against and this keeps the coupling in one
 * named place.
 */
async function leadExists(leadId: number): Promise<boolean> {
  const id = toNumber(leadId);
  if (id === null || !Number.isInteger(id) || id <= 0) return false;
  const all = await leads.all();
  return all.some((lead) => lead.id === id);
}

function capLimit(limit?: number): number {
  if (!limit || !Number.isFinite(limit) || limit <= 0) return 500;
  return Math.min(Math.floor(limit), 500);
}

/** Exposed for the route layer's allow-list, so the two cannot drift. */
export const CUSTOMER_WRITABLE_FIELDS = Object.keys(WRITABLE);
