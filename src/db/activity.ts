import { sql } from './connection';
import {
  ACTIVITY_ACTIONS,
  ACTIVITY_SUBJECTS,
  type ActivityAction,
  type ActivityEvent,
  type ActivitySubject,
} from '../services/crm-types';
import { toNullableEnum, toRequiredNumber, toRequiredText, toText } from './crm-rows';

/**
 * The append-only activity log (plan §7.3).
 *
 * Three properties, each of which is the reason this module has no `update` and
 * no `delete`:
 *
 *  - **Append-only.** History is the record. A log that can be edited is not
 *    evidence of anything, which is exactly the stance the discovery decision
 *    log takes.
 *  - **Soft subject.** `(subject_type, subject_id)` rather than a foreign key,
 *    so one table records dealers, models, units, offers and photos alike. The
 *    cost is that a subject can be missing; the benefit is that archiving a
 *    subject never orphans or cascades away its history.
 *  - **Self-describing.** `detail_json` carries the before/after payload, so a
 *    reader never needs a second table to understand what changed.
 *
 * `from_state`/`to_state` are generic text: they hold `status`, `review_status`,
 * `publication_status`, an availability value, or nothing at all, depending on
 * the action. Keeping them untyped is deliberate — the alternative is a column
 * per kind of transition.
 */

interface EventRow {
  id: number;
  subject_type: string;
  subject_id: number;
  actor: string;
  action: string;
  from_state: string | null;
  to_state: string | null;
  detail_json: string | null;
  created_at: string;
}

function parse(row: EventRow): ActivityEvent {
  return {
    id: toRequiredNumber(row.id),
    subjectType: toRequiredText(row.subject_type) as ActivitySubject,
    subjectId: toRequiredNumber(row.subject_id),
    actor: toRequiredText(row.actor),
    action: toRequiredText(row.action) as ActivityAction,
    fromState: toText(row.from_state),
    toState: toText(row.to_state),
    detailJson: toText(row.detail_json),
    createdAt: toRequiredText(row.created_at),
  };
}

export interface LogInput {
  subjectType: ActivitySubject;
  subjectId: number;
  actor: string;
  action: ActivityAction;
  fromState?: string | null;
  toState?: string | null;
  /** Any JSON-serializable detail: old→new values, ids, reasons. */
  detail?: unknown;
}

export interface ActivityQuery {
  subjectType?: ActivitySubject;
  subjectId?: number;
  action?: ActivityAction;
  limit?: number;
}

/** The label recorded for the single shared admin identity (C1, plan §9.1). */
export const DEFAULT_ACTOR = 'admin';

const MAX_LIMIT = 500;
const DEFAULT_LIMIT = 100;

export const activity = {
  /**
   * Appends one event.
   *
   * Returns the stored row so a caller can confirm what was logged rather than
   * assert it. Unknown action or subject names are still written — the log must
   * never lose an event because this build did not know its name yet — but the
   * detail is serialized defensively so a circular value cannot throw here and
   * lose the event entirely.
   */
  async log(input: LogInput): Promise<ActivityEvent> {
    const id = await sql.insert(
      `INSERT INTO activity_events
         (subject_type, subject_id, actor, action, from_state, to_state, detail_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        input.subjectType,
        input.subjectId,
        input.actor || DEFAULT_ACTOR,
        input.action,
        input.fromState ?? null,
        input.toState ?? null,
        serializeDetail(input.detail),
      ]
    );
    const row = await sql.get<EventRow>('SELECT * FROM activity_events WHERE id = ?', [id]);
    // The row was just inserted in this connection; a missing row would mean the
    // database lost a write, which must surface rather than be papered over.
    if (!row) throw new Error('activity event was not persisted');
    return parse(row);
  },

  async get(id: number): Promise<ActivityEvent | null> {
    const row = await sql.get<EventRow>('SELECT * FROM activity_events WHERE id = ?', [id]);
    return row ? parse(row) : null;
  },

  /** Events for one subject, newest first. */
  async forSubject(subjectType: ActivitySubject, subjectId: number, limit = DEFAULT_LIMIT): Promise<ActivityEvent[]> {
    const rows = await sql.all<EventRow>(
      `SELECT * FROM activity_events
        WHERE subject_type = ? AND subject_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT ?`,
      [subjectType, subjectId, capLimit(limit)]
    );
    return rows.map(parse);
  },

  /** The whole log, newest first, optionally filtered. */
  async list(query: ActivityQuery = {}): Promise<ActivityEvent[]> {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (query.subjectType) {
      where.push('subject_type = ?');
      params.push(query.subjectType);
    }
    if (query.subjectId !== undefined) {
      where.push('subject_id = ?');
      params.push(query.subjectId);
    }
    if (query.action) {
      where.push('action = ?');
      params.push(query.action);
    }

    params.push(capLimit(query.limit ?? DEFAULT_LIMIT));
    const rows = await sql.all<EventRow>(
      `SELECT * FROM activity_events
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY created_at DESC, id DESC
        LIMIT ?`,
      params
    );
    return rows.map(parse);
  },

  /** Total events recorded, for an admin overview. */
  async count(): Promise<number> {
    const row = await sql.get<{ n: number }>('SELECT COUNT(*) AS n FROM activity_events');
    return toRequiredNumber(row?.n);
  },

  /**
   * True when a name is one this build knows. Used by tests and by the future
   * admin view to distinguish a known action from one written by a newer build.
   */
  isKnownAction(value: unknown): value is ActivityAction {
    return (ACTIVITY_ACTIONS as readonly string[]).includes(String(value));
  },

  isKnownSubject(value: unknown): value is ActivitySubject {
    return (ACTIVITY_SUBJECTS as readonly string[]).includes(String(value));
  },

  /**
   * Reads a stored event back with its detail parsed, or `null` when the detail
   * is not valid JSON. Never throws: an unreadable detail must not make the log
   * itself unreadable.
   */
  async detailOf(id: number): Promise<unknown> {
    const event = await this.get(id);
    return parseDetail(event?.detailJson ?? null);
  },
};

/** Normalizes an action read from a row that a newer build may have written. */
export function normalizeAction(value: unknown): ActivityAction | null {
  return toNullableEnum(value, ACTIVITY_ACTIONS);
}

export function normalizeSubject(value: unknown): ActivitySubject | null {
  return toNullableEnum(value, ACTIVITY_SUBJECTS);
}

function capLimit(limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return DEFAULT_LIMIT;
  return Math.min(Math.floor(limit), MAX_LIMIT);
}

function serializeDetail(detail: unknown): string | null {
  if (detail === undefined || detail === null) return null;
  try {
    return JSON.stringify(detail);
  } catch {
    // A circular or otherwise unserializable detail must not lose the event.
    return JSON.stringify({ unserializable: true });
  }
}

function parseDetail(text: string | null): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
