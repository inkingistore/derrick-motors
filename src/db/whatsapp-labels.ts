import { sql } from './connection';

export interface WhatsAppLabel {
  id: number;
  name: string;
  color: string | null;
  createdByEmployeeId: number | null;
  createdAt: string;
  updatedAt: string;
}

type Row = { id: number; name: string; color: string | null; created_by_employee_id: number | null; created_at: string; updated_at: string };
function shape(r: Row): WhatsAppLabel {
  return {
    id: Number(r.id),
    name: r.name,
    color: r.color ?? null,
    createdByEmployeeId: r.created_by_employee_id === null || r.created_by_employee_id === undefined ? null : Number(r.created_by_employee_id),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function normalizeName(name: string): string {
  return String(name || '').trim().replace(/\s+/g, ' ');
}

export const whatsappLabels = {
  normalizeName,
  async list() {
    const rows = await sql.all<Row>('SELECT * FROM whatsapp_labels ORDER BY name ASC, id ASC');
    return rows.map(shape);
  },
  async get(id: number) {
    const row = await sql.get<Row>('SELECT * FROM whatsapp_labels WHERE id=?', [id]);
    return row ? shape(row) : null;
  },
  async findByName(name: string) {
    const normalized = normalizeName(name);
    if (!normalized) return null;
    const row = await sql.get<Row>('SELECT * FROM whatsapp_labels WHERE LOWER(name)=LOWER(?) LIMIT 1', [normalized]);
    return row ? shape(row) : null;
  },
  async create(input: { name: string; color?: string | null; createdByEmployeeId?: number | null }) {
    const name = normalizeName(input.name);
    if (!name) throw new Error('Label name is required');
    if (name.length > 40) throw new Error('Label name is too long');
    const existing = await this.findByName(name);
    if (existing) throw new Error('Label name already exists');
    const id = await sql.insert(
      `INSERT INTO whatsapp_labels (name, color, created_by_employee_id) VALUES (?,?,?)`,
      [name, input.color?.trim() || null, input.createdByEmployeeId ?? null]
    );
    const row = await this.get(Number(id));
    if (!row) throw new Error('LABEL_NOT_CREATED');
    return row;
  },
  async update(id: number, input: { name?: string; color?: string | null }) {
    const current = await this.get(id);
    if (!current) return null;
    const name = input.name !== undefined ? normalizeName(input.name) : current.name;
    if (!name) throw new Error('Label name is required');
    if (name.length > 40) throw new Error('Label name is too long');
    const dup = await sql.get<Row>('SELECT * FROM whatsapp_labels WHERE LOWER(name)=LOWER(?) AND id<>? LIMIT 1', [name, id]);
    if (dup) throw new Error('Label name already exists');
    const color = input.color !== undefined ? (input.color?.trim() || null) : current.color;
    await sql.run(`UPDATE whatsapp_labels SET name=?, color=?, updated_at=${sql.nowExpr} WHERE id=?`, [name, color, id]);
    return this.get(id);
  },
  async delete(id: number) {
    await sql.run('DELETE FROM whatsapp_conversation_labels WHERE label_id=?', [id]);
    await sql.run('DELETE FROM whatsapp_labels WHERE id=?', [id]);
  },
  async listForConversation(conversationId: number) {
    const rows = await sql.all<Row>(
      `SELECT l.* FROM whatsapp_labels l
       INNER JOIN whatsapp_conversation_labels cl ON cl.label_id = l.id
       WHERE cl.conversation_id=?
       ORDER BY l.name ASC, l.id ASC`,
      [conversationId]
    );
    return rows.map(shape);
  },
  async listForConversations(conversationIds: number[]) {
    const ids = conversationIds.filter((id) => Number.isSafeInteger(id) && id > 0);
    if (ids.length === 0) return new Map<number, WhatsAppLabel[]>();
    const placeholders = ids.map(() => '?').join(',');
    const rows = await sql.all<Row & { conversation_id: number }>(
      `SELECT l.*, cl.conversation_id
       FROM whatsapp_labels l
       INNER JOIN whatsapp_conversation_labels cl ON cl.label_id = l.id
       WHERE cl.conversation_id IN (${placeholders})
       ORDER BY l.name ASC, l.id ASC`,
      ids
    );
    const map = new Map<number, WhatsAppLabel[]>();
    for (const row of rows) {
      const convId = Number(row.conversation_id);
      const list = map.get(convId) || [];
      list.push(shape(row));
      map.set(convId, list);
    }
    return map;
  },
  async assign(conversationId: number, labelId: number, employeeId?: number | null) {
    const label = await this.get(labelId);
    if (!label) throw new Error('Label not found');
    // Idempotent
    const existing = await sql.get<{ conversation_id: number }>('SELECT conversation_id FROM whatsapp_conversation_labels WHERE conversation_id=? AND label_id=?', [conversationId, labelId]);
    if (!existing) {
      await sql.run('INSERT INTO whatsapp_conversation_labels (conversation_id, label_id, assigned_by_employee_id) VALUES (?,?,?)', [conversationId, labelId, employeeId ?? null]);
    }
    return label;
  },
  async unassign(conversationId: number, labelId: number) {
    await sql.run('DELETE FROM whatsapp_conversation_labels WHERE conversation_id=? AND label_id=?', [conversationId, labelId]);
  },
  async conversationIdsForLabel(labelId: number) {
    const rows = await sql.all<{ conversation_id: number }>('SELECT conversation_id FROM whatsapp_conversation_labels WHERE label_id=?', [labelId]);
    return rows.map((r) => Number(r.conversation_id));
  },
};
