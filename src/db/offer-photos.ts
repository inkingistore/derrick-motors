import { sql } from './connection';
import { activity, DEFAULT_ACTOR } from './activity';
import { isArchived, toBool, toNumber, toRequiredNumber, toRequiredText, toText } from './crm-rows';
import type { OfferPhoto } from '../services/crm-types';

/** Engine-portable "now" (`datetime('now')` on SQLite, `now()` on Postgres). */
const NOW = sql.nowExpr;

/**
 * Photos attached to a dealer's offer (C4, C6, C28, OD-4).
 *
 * **The privacy rule, and why this file stores no bytes.** The approved design
 * is **P1**: offer photos live in a **private** storage bucket, are viewed by an
 * admin through short-lived signed URLs generated on demand, and are copied into
 * public storage **only** when an admin explicitly approves one for publication.
 *
 * So this repository does exactly one thing with the location: it stores and
 * returns an **opaque reference**. It never builds a URL, never uploads, never
 * signs, and never copies. Concretely:
 *
 *  - **No public URL is written here for a confidential photo.** The earlier
 *    draft's idea of reusing the public `cars` bucket is withdrawn — a URL in a
 *    public bucket is readable by anyone who has it, whether or not the UI links
 *    to it. Hiding a photo is not privacy.
 *  - **`url` is a private object reference** under P1. Uploading to the private
 *    bucket and signing are deliberately *not* implemented in this step; a
 *    caller supplies a reference that the storage layer produced.
 *  - **`isRepresentative` is the only publication decision** and it is **false
 *    by default**. A photo never becomes public because it exists; only an
 *    explicit admin action marks it (C6, OD-5).
 *  - **Archived, never deleted.** `archivedAt` hides a photo from the working
 *    set while the row and its history survive (§7.6).
 */

interface Row {
  id: number;
  offer_id: number;
  url: string;
  attribution: string | null;
  position: number | null;
  is_representative: number | boolean | null;
  archived_at: string | null;
  created_at: string;
}

function parse(row: Row): OfferPhoto {
  return {
    id: toRequiredNumber(row.id),
    offerId: toRequiredNumber(row.offer_id),
    // Returned as stored, uninterpreted: this layer intentionally cannot tell a
    // private object name from anything else, so it never rewrites it.
    url: toRequiredText(row.url),
    attribution: toText(row.attribution),
    position: toRequiredNumber(row.position),
    isRepresentative: toBool(row.is_representative),
    archivedAt: toText(row.archived_at),
    createdAt: toRequiredText(row.created_at),
  };
}

export interface PhotoInput {
  offerId: number;
  /** A private object reference for the offer's photo. Never a public URL. */
  url: string;
  attribution?: string | null;
  position?: number;
}

export interface PhotoQuery {
  offerId?: number;
  /** Only photos explicitly approved for publication. */
  representativeOnly?: boolean;
  includeArchived?: boolean;
  limit?: number;
}

export const offerPhotos = {
  /**
   * Attaches a photo reference to an offer.
   *
   * `isRepresentative` is **not** an input: a newly added photo is always
   * internal. Promotion to representative is a separate, explicit call, which is
   * what keeps C6's "only a chosen photo may be public" true by construction.
   */
  async add(input: PhotoInput, actor = DEFAULT_ACTOR): Promise<OfferPhoto> {
    const position = input.position ?? (await nextPosition(input.offerId));
    const id = await sql.insert(
      `INSERT INTO offer_photos (offer_id, url, attribution, position, is_representative)
       VALUES (?, ?, ?, ?, 0)`,
      [input.offerId, input.url, input.attribution ?? null, position]
    );

    await activity.log({
      subjectType: 'offer_photo',
      subjectId: id,
      actor,
      action: 'offer_photo_added',
      detail: { offerId: input.offerId, position, attribution: input.attribution ?? null },
    });

    const created = await this.get(id);
    if (!created) throw new Error('offer photo was not persisted');
    return created;
  },

  async get(id: number): Promise<OfferPhoto | null> {
    const row = await sql.get<Row>('SELECT * FROM offer_photos WHERE id = ?', [id]);
    return row ? parse(row) : null;
  },

  /** Photos of one offer, in display order, newest-added last. */
  async forOffer(offerId: number, includeArchived = false): Promise<OfferPhoto[]> {
    const rows = await sql.all<Row>(
      `SELECT * FROM offer_photos
        WHERE offer_id = ? ${includeArchived ? '' : 'AND archived_at IS NULL'}
        ORDER BY position ASC, id ASC`,
      [offerId]
    );
    return rows.map(parse);
  },

  /** Only the photos an admin explicitly approved for publication (C6, OD-5). */
  async representativeFor(offerId: number): Promise<OfferPhoto[]> {
    const rows = await sql.all<Row>(
      `SELECT * FROM offer_photos
        WHERE offer_id = ? AND is_representative = 1 AND archived_at IS NULL
        ORDER BY position ASC, id ASC`,
      [offerId]
    );
    return rows.map(parse);
  },

  async list(query: PhotoQuery = {}): Promise<OfferPhoto[]> {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (!query.includeArchived) where.push('archived_at IS NULL');
    if (query.offerId !== undefined) {
      where.push('offer_id = ?');
      params.push(query.offerId);
    }
    if (query.representativeOnly) where.push('is_representative = 1');

    params.push(capLimit(query.limit));
    const rows = await sql.all<Row>(
      `SELECT * FROM offer_photos
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY offer_id ASC, position ASC, id ASC
        LIMIT ?`,
      params
    );
    return rows.map(parse);
  },

  async setPosition(id: number, position: number, actor = DEFAULT_ACTOR): Promise<OfferPhoto | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (current.position === position) return current;

    await sql.run('UPDATE offer_photos SET position = ? WHERE id = ?', [position, id]);
    await activity.log({
      subjectType: 'offer_photo',
      subjectId: id,
      actor,
      action: 'offer_photo_added',
      detail: { field: 'position', from: current.position, to: position },
    });
    return this.get(id);
  },

  /**
   * Marks or unmarks a photo as fit for public use (OD-5).
   *
   * This is the **only** path that can make a photo publishable, and it is the
   * admin's explicit choice. Unmarking is equally supported, so a decision can
   * be reversed without deleting anything.
   *
   * It records the decision but performs no copy: under P1 the copy into public
   * storage happens in the publish gate (S8), deliberately, and not here.
   */
  async setRepresentative(id: number, isRepresentative: boolean, actor = DEFAULT_ACTOR): Promise<OfferPhoto | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (current.isRepresentative === isRepresentative) return current;

    await sql.run('UPDATE offer_photos SET is_representative = ? WHERE id = ?', [isRepresentative ? 1 : 0, id]);
    await activity.log({
      subjectType: 'offer_photo',
      subjectId: id,
      actor,
      action: isRepresentative ? 'representative_photos_set' : 'offer_photo_archived',
      fromState: current.isRepresentative ? 'representative' : 'internal',
      toState: isRepresentative ? 'representative' : 'internal',
      detail: { offerId: current.offerId },
    });

    return this.get(id);
  },

  /** Archives a photo. Not a delete, so the record and its decision survive. */
  async archive(id: number, reason: string | null = null, actor = DEFAULT_ACTOR): Promise<OfferPhoto | null> {
    const current = await this.get(id);
    if (!current) return null;
    if (isArchived(current.archivedAt)) return current;

    await sql.run(
      `UPDATE offer_photos SET archived_at = ${NOW}, is_representative = 0 WHERE id = ?`,
      [id]
    );
    await activity.log({
      subjectType: 'offer_photo',
      subjectId: id,
      actor,
      action: 'offer_photo_archived',
      detail: { reason, offerId: current.offerId },
    });

    return this.get(id);
  },

  /**
   * Records that a photo's **stored bytes** were removed (the explicit delete
   * half of "archive/delete", OD-4 / P1).
   *
   * Deliberately separate from `archive()`: archiving is non-destructive and is
   * the default, while this is the single deliberate destructive path. It
   * touches no row state — it only logs the decision, so the record of *what was
   * deleted and by whom* survives the deletion. The caller is responsible for
   * calling `removePrivateObject()`; keeping the two apart is what lets the
   * record outlive the bytes.
   */
  async logObjectRemoved(id: number, reason: string | null = null, actor = DEFAULT_ACTOR): Promise<OfferPhoto | null> {
    const current = await this.get(id);
    if (!current) return null;

    await activity.log({
      subjectType: 'offer_photo',
      subjectId: id,
      actor,
      action: 'offer_photo_object_removed',
      detail: { reason, offerId: current.offerId },
    });

    return this.get(id);
  },

  async count(offerId?: number): Promise<number> {
    const row =
      offerId === undefined
        ? await sql.get<{ n: number }>('SELECT COUNT(*) AS n FROM offer_photos WHERE archived_at IS NULL')
        : await sql.get<{ n: number }>(
            'SELECT COUNT(*) AS n FROM offer_photos WHERE archived_at IS NULL AND offer_id = ?',
            [offerId]
          );
    return toRequiredNumber(row?.n);
  },
};

async function nextPosition(offerId: number): Promise<number> {
  const row = await sql.get<{ m: number | null }>(
    'SELECT MAX(position) AS m FROM offer_photos WHERE offer_id = ?',
    [offerId]
  );
  const max = toNumber(row?.m);
  return max === null ? 0 : max + 1;
}

function capLimit(limit?: number): number {
  if (!limit || !Number.isFinite(limit) || limit <= 0) return 500;
  return Math.min(Math.floor(limit), 500);
}
