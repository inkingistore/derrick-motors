import { sql } from './connection';
import { newPublicId } from '../services/crm-identity';
import { whatsappPhoneVariants as phoneVariants } from '../lib/whatsapp-phone';

export interface WhatsAppConversation {
  id: number;
  publicId: string;
  customerId: number | null;
  customerName: string | null;
  employeeId: number | null;
  assignedEmployeeName: string | null;
  /** Immutable source attribution from the linked customer, never from assignment. */
  originalSourceSellerEmployeeId: number | null;
  phoneNumberId: string | null;
  customerPhone: string;
  status: 'open' | 'closed' | 'transferred';
  handlingMode: 'ai' | 'human';
  handlingChangedBy: string | null;
  handlingChangedAt: string | null;
  lastReadAt: string | null;
  unreadCount: number;
  lastMessagePreview: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

type Row = {
  id: number; public_id: string; customer_id: number | null; customer_name?: string | null; employee_id: number | null; assigned_employee_name?: string | null; original_source_seller_employee_id?: number | null; phone_number_id: string | null;
  customer_phone: string; status: string; handling_mode: string; handling_changed_by: string | null; handling_changed_at: string | null; last_read_at: string | null; unread_count?: number; last_message_preview?: string | null;
  created_at: string; updated_at: string; archived_at: string | null;
};

/**
 * Enriched columns shared by every conversation read. `original_source_seller_employee_id`
 * comes only from the linked Customer's immutable attribution — never from the
 * conversation's operational `employee_id`, assignment history, or activity events.
 */
const ENRICHED_COLUMNS = `c.*,
  (SELECT m.body FROM whatsapp_messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_preview,
  (SELECT cust.name FROM customers cust WHERE cust.id = c.customer_id) AS customer_name,
  (SELECT cust.original_source_seller_employee_id FROM customers cust WHERE cust.id = c.customer_id) AS original_source_seller_employee_id,
  (SELECT e.full_name FROM employees e WHERE e.id = c.employee_id) AS assigned_employee_name`;

function shape(r: Row): WhatsAppConversation {
  return {
    id: Number(r.id),
    publicId: r.public_id,
    customerId: r.customer_id === null ? null : Number(r.customer_id),
    customerName: r.customer_name ?? null,
    employeeId: r.employee_id === null ? null : Number(r.employee_id),
    assignedEmployeeName: r.assigned_employee_name ?? null,
    originalSourceSellerEmployeeId: r.original_source_seller_employee_id === null || r.original_source_seller_employee_id === undefined
      ? null
      : Number(r.original_source_seller_employee_id),
    phoneNumberId: r.phone_number_id,
    customerPhone: r.customer_phone,
    status: r.status as WhatsAppConversation['status'],
    handlingMode: r.handling_mode === 'human' ? 'human' : 'ai',
    handlingChangedBy: r.handling_changed_by,
    handlingChangedAt: r.handling_changed_at,
    lastReadAt: r.last_read_at,
    unreadCount: Number(r.unread_count ?? 0),
    lastMessagePreview: r.last_message_preview ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    archivedAt: r.archived_at,
  };
}

export const whatsappConversations = {
  async get(id: number) {
    const row = await sql.get<Row>(`SELECT ${ENRICHED_COLUMNS}
      FROM whatsapp_conversations c WHERE c.id=?`, [id]);
    return row ? shape(row) : null;
  },
  /**
   * Exact-number routing only. A conversation is reused only when the receiving
   * Phone Number ID and the operational employee both match. We deliberately do
   * NOT fall back to another number for the same phone: that would silently
   * rewrite where a customer contacted us and could cross seller boundaries.
   */
  async findOpen(customerPhone: string, phoneNumberId: string | null, employeeId: number | null) {
    const variants = phoneVariants(customerPhone);
    const raw = String(customerPhone || '').trim();
    if (raw && !variants.includes(raw)) variants.push(raw);
    if (raw.replace(/^\+/, '') && !variants.includes(raw.replace(/^\+/, ''))) variants.push(raw.replace(/^\+/, ''));
    if (!variants.length) return null;
    const placeholders = variants.map(() => '?').join(',');
    const row = await sql.get<Row>(`SELECT ${ENRICHED_COLUMNS}
      FROM whatsapp_conversations c
      WHERE c.customer_phone IN (${placeholders})
        AND COALESCE(c.phone_number_id,'')=COALESCE(?, '')
        AND COALESCE(c.employee_id,0)=COALESCE(?,0)
        AND c.archived_at IS NULL AND c.status IN ('open','transferred')
      ORDER BY c.updated_at DESC, c.id DESC LIMIT 1`,
      [...variants, phoneNumberId, employeeId]
    );
    return row ? shape(row) : null;
  },

  async findOpenByExactNumber(customerPhone: string, phoneNumberId: string | null) {
    const variants = phoneVariants(customerPhone);
    const raw = String(customerPhone || '').trim();
    if (raw && !variants.includes(raw)) variants.push(raw);
    if (raw.replace(/^\+/, '') && !variants.includes(raw.replace(/^\+/, ''))) variants.push(raw.replace(/^\+/, ''));
    if (!variants.length) return null;
    const placeholders = variants.map(() => '?').join(',');
    const row = await sql.get<Row>(`SELECT ${ENRICHED_COLUMNS}
      FROM whatsapp_conversations c
      WHERE c.customer_phone IN (${placeholders})
        AND COALESCE(c.phone_number_id,'')=COALESCE(?, '')
        AND c.archived_at IS NULL AND c.status IN ('open','transferred')
      ORDER BY c.updated_at DESC, c.id DESC LIMIT 1`,
      [...variants, phoneNumberId]
    );
    return row ? shape(row) : null;
  },
  async create(input: { customerPhone: string; customerId?: number | null; employeeId?: number | null; phoneNumberId?: string | null }) {
    const id = await sql.insert(`INSERT INTO whatsapp_conversations (public_id, customer_id, employee_id, phone_number_id, customer_phone, status)
      VALUES (?,?,?,?,?,'open')`, [newPublicId('waconv'), input.customerId ?? null, input.employeeId ?? null, input.phoneNumberId ?? null, input.customerPhone]);
    const created = await this.get(id);
    if (!created) throw new Error('WHATSAPP_CONVERSATION_NOT_CREATED');
    return created;
  },
  async getOrCreate(input: { customerPhone: string; customerId?: number | null; employeeId?: number | null; phoneNumberId?: string | null }) {
    const existing = await this.findOpen(input.customerPhone, input.phoneNumberId ?? null, input.employeeId ?? null);
    if (existing) return existing;
    return this.create(input);
  },
  async listForEmployee(employeeId: number, limit = 100) {
    const rows = await sql.all<Row>(`SELECT ${ENRICHED_COLUMNS}
      FROM whatsapp_conversations c WHERE c.employee_id=? AND c.archived_at IS NULL ORDER BY c.updated_at DESC LIMIT ?`, [employeeId, Math.min(Math.max(limit, 1), 300)]);
    return rows.map(shape);
  },
  /**
   * Optional `originalSourceSellerEmployeeId` restricts results to conversations
   * whose linked Customer was explicitly attributed to that seller. Unattributed
   * customers are excluded, so no sales user ever sees them as "theirs" by guess.
   */
  async listAll(limit = 100, offset = 0, originalSourceSellerEmployeeId?: number) {
    const safeLimit = Math.min(Math.max(limit, 1), 300);
    const safeOffset = Math.max(offset, 0);
    const restrictSource = Number.isSafeInteger(originalSourceSellerEmployeeId) && (originalSourceSellerEmployeeId as number) > 0;
    const rows = await sql.all<Row>(`SELECT (SELECT COUNT(*) FROM whatsapp_messages m WHERE m.conversation_id = c.id AND m.direction = 'inbound' AND (c.last_read_at IS NULL OR m.created_at > c.last_read_at)) AS unread_count, ${ENRICHED_COLUMNS}
      FROM whatsapp_conversations c
      WHERE c.archived_at IS NULL
        ${restrictSource ? 'AND c.customer_id IN (SELECT cust.id FROM customers cust WHERE cust.original_source_seller_employee_id=?)' : ''}
      ORDER BY c.updated_at DESC LIMIT ? OFFSET ?`,
      restrictSource ? [originalSourceSellerEmployeeId, safeLimit, safeOffset] : [safeLimit, safeOffset]);
    return rows.map(shape);
  },
  async markRead(id: number) {
    await sql.run(`UPDATE whatsapp_conversations SET last_read_at = ${sql.nowExpr}, updated_at = ${sql.nowExpr} WHERE id = ?`, [id]);
    return this.get(id);
  },
  async transfer(id: number, toEmployeeId: number, actor: string, reason?: string | null) {
    const current = await this.get(id);
    if (!current) return null;
    await sql.run(`UPDATE whatsapp_conversations SET employee_id=?, status='transferred', updated_at=${sql.nowExpr} WHERE id=?`, [toEmployeeId, id]);
    await sql.insert('INSERT INTO activity_events (subject_type,subject_id,actor,action,from_state,to_state,detail_json) VALUES (?,?,?,?,?,?,?)',
      ['whatsapp_conversation', id, actor, 'conversation_transferred', String(current.employeeId ?? ''), String(toEmployeeId), JSON.stringify({ reason: reason || null })]);
    return this.get(id);
  },
  async touch(id: number) {
    await sql.run(`UPDATE whatsapp_conversations SET updated_at=${sql.nowExpr} WHERE id=?`, [id]);
  },
  /**
   * Explicit administrative repair only. Phase 2 never calls this from a send,
   * reply or inbound path: the receiving Phone Number ID is preserved exactly
   * and a missing/unregistered number is surfaced for review instead of silently
   * rewritten to another seller's number.
   */
  async updatePhoneNumberId(id: number, phoneNumberId: string) {
    await sql.run(`UPDATE whatsapp_conversations SET phone_number_id=?, updated_at=${sql.nowExpr} WHERE id=?`, [phoneNumberId, id]);
    return this.get(id);
  },
  async setHandlingMode(id: number, mode: 'ai' | 'human', actor: string) {
    await sql.run(`UPDATE whatsapp_conversations SET handling_mode=?, handling_changed_by=?, handling_changed_at=${sql.nowExpr}, updated_at=${sql.nowExpr} WHERE id=?`, [mode, actor, id]);
    return this.get(id);
  },
};

export const whatsappConversationNotes = {
  async list(conversationId: number) {
    return sql.all<{ id: number; conversation_id: number; author_employee_id: number | null; author_label: string; body: string; created_at: string }>(
      'SELECT * FROM whatsapp_conversation_notes WHERE conversation_id=? ORDER BY created_at ASC', [conversationId]
    );
  },
  async add(input: { conversationId: number; authorEmployeeId?: number | null; authorLabel: string; body: string }) {
    const id = await sql.insert('INSERT INTO whatsapp_conversation_notes (conversation_id, author_employee_id, author_label, body) VALUES (?,?,?,?)',
      [input.conversationId, input.authorEmployeeId ?? null, input.authorLabel, input.body]);
    const row = await sql.get<{ id: number; conversation_id: number; author_employee_id: number | null; author_label: string; body: string; created_at: string }>('SELECT * FROM whatsapp_conversation_notes WHERE id=?', [id]);
    if (!row) throw new Error('WHATSAPP_NOTE_NOT_SAVED');
    return row;
  },
};
