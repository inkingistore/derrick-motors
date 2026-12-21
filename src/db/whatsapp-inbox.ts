import { sql } from './connection';
import type { SqlParam } from './base';
import { whatsappConversations } from './whatsapp-conversations';
import { customers } from './customers';
import { whatsappPhoneVariants, compactPhoneSql } from '../lib/whatsapp-phone';

interface WhatsAppRecordInput {
  wamid?: string | null;
  phone: string;
  direction: 'inbound' | 'outbound';
  body: string;
  status?: string;
  messageType?: string;
  phoneNumberId?: string | null;
  employeeId?: number | null;
  /** When the caller already resolved the conversation thread, persist into that exact conversation. */
  conversationId?: number | null;
  replyToWamid?: string | null;
  replyToMessageId?: number | null;
  replyToPreview?: string | null;
  mediaId?: string | null;
  mediaMimeType?: string | null;
  mediaFilename?: string | null;
  mediaSize?: number | null;
  mediaSha256?: string | null;
  mediaStoragePath?: string | null;
  mediaStatus?: string | null;
  /** Provenance of a persisted message: cloud_api, history, or business_app. */
  waChannel?: string | null;
}

export interface WhatsAppMessage {
  id: number;
  wamid: string | null;
  phone: string;
  direction: 'inbound' | 'outbound';
  messageType: string;
  body: string;
  deliveryStatus: string;
  customerId: number | null;
  phoneNumberId: string | null;
  conversationId: number | null;
  replyToWamid: string | null;
  replyToMessageId: number | null;
  replyToPreview: string | null;
  mediaId: string | null;
  mediaMimeType: string | null;
  mediaFilename: string | null;
  mediaSize: number | null;
  mediaSha256: string | null;
  mediaStoragePath: string | null;
  mediaStatus: string | null;
  waChannel: string | null;
  createdAt: string;
}

type Row = {
  id: number; wamid: string | null; phone: string; direction: string; message_type: string; body: string;
  delivery_status: string; customer_id: number | null; phone_number_id: string | null; employee_id: number | null;
  conversation_id?: number | null; created_at: string;
  reply_to_wamid?: string | null; reply_to_message_id?: number | null; reply_to_preview?: string | null;
  media_id?: string | null; media_mime_type?: string | null; media_filename?: string | null;
  media_size?: number | null; media_sha256?: string | null; media_storage_path?: string | null; media_status?: string | null;
  wa_channel?: string | null;
};

function shape(r: Row): WhatsAppMessage {
  return {
    id: Number(r.id),
    wamid: r.wamid ?? null,
    phone: r.phone,
    direction: r.direction as WhatsAppMessage['direction'],
    messageType: r.message_type,
    body: r.body,
    deliveryStatus: r.delivery_status,
    customerId: r.customer_id === null ? null : Number(r.customer_id),
    phoneNumberId: r.phone_number_id ?? null,
    conversationId: r.conversation_id === null || r.conversation_id === undefined ? null : Number(r.conversation_id),
    replyToWamid: r.reply_to_wamid ?? null,
    replyToMessageId: r.reply_to_message_id === null || r.reply_to_message_id === undefined ? null : Number(r.reply_to_message_id),
    replyToPreview: r.reply_to_preview ?? null,
    mediaId: r.media_id ?? null,
    mediaMimeType: r.media_mime_type ?? null,
    mediaFilename: r.media_filename ?? null,
    mediaSize: r.media_size === null || r.media_size === undefined ? null : Number(r.media_size),
    mediaSha256: r.media_sha256 ?? null,
    mediaStoragePath: r.media_storage_path ?? null,
    mediaStatus: r.media_status ?? null,
    waChannel: r.wa_channel ?? null,
    createdAt: r.created_at,
  };
}

const SELECT_COLS = `id, wamid, phone, direction, message_type, body, delivery_status, customer_id, phone_number_id, employee_id, conversation_id, reply_to_wamid, reply_to_message_id, reply_to_preview, media_id, media_mime_type, media_filename, media_size, media_sha256, media_storage_path, media_status, wa_channel, created_at`;

export const whatsappInbox = {
  async hasWamid(wamid: string) {
    return Boolean(await sql.get<{ id: number }>('SELECT id FROM whatsapp_messages WHERE wamid=?', [wamid]));
  },
  async getById(id: number) {
    const row = await sql.get<Row>(`SELECT ${SELECT_COLS} FROM whatsapp_messages WHERE id=?`, [id]);
    return row ? shape(row) : null;
  },
  async getByWamid(wamid: string) {
    const row = await sql.get<Row>(`SELECT ${SELECT_COLS} FROM whatsapp_messages WHERE wamid=?`, [wamid]);
    return row ? shape(row) : null;
  },
  async findByIdInConversation(conversationId: number, messageId: number) {
    const row = await sql.get<Row>(`SELECT ${SELECT_COLS} FROM whatsapp_messages WHERE id=? AND conversation_id=?`, [messageId, conversationId]);
    return row ? shape(row) : null;
  },
  async recordIfNew(input: WhatsAppRecordInput) {
    const customer = await customers.findByWhatsAppPhone(input.phone);
    if (input.wamid) {
      const existing = await sql.get<Row>(`SELECT ${SELECT_COLS} FROM whatsapp_messages WHERE wamid=?`, [input.wamid]);
      if (existing) {
        const requestedConversationId = Number(input.conversationId);
        if (Number.isSafeInteger(requestedConversationId) && requestedConversationId > 0
          && (existing.conversation_id === null || existing.conversation_id === undefined)) {
          const conversation = await whatsappConversations.get(requestedConversationId);
          if (conversation) {
            await sql.run('UPDATE whatsapp_messages SET conversation_id=? WHERE id=?', [conversation.id, existing.id]);
            return { message: shape({ ...existing, conversation_id: conversation.id }), inserted: false };
          }
        }
        return { message: shape(existing), inserted: false };
      }
    }
    let conversationId = Number(input.conversationId);
    let conversation;
    if (Number.isSafeInteger(conversationId) && conversationId > 0) {
      conversation = await whatsappConversations.get(conversationId);
    }
    if (!conversation) {
      conversationId = 0;
      conversation = await whatsappConversations.getOrCreate({ customerPhone: input.phone, customerId: customer?.id ?? null, employeeId: input.employeeId ?? null, phoneNumberId: input.phoneNumberId ?? null });
    }
    const values = [
      input.wamid ?? null,
      input.phone,
      input.direction,
      input.messageType ?? 'text',
      input.body,
      input.status ?? (input.direction === 'inbound' ? 'received' : 'sent'),
      customer?.id ?? null,
      input.phoneNumberId ?? null,
      input.employeeId ?? null,
      conversation.id,
      input.replyToWamid ?? null,
      input.replyToMessageId ?? null,
      input.replyToPreview ?? null,
      input.mediaId ?? null,
      input.mediaMimeType ?? null,
      input.mediaFilename ?? null,
      input.mediaSize ?? null,
      input.mediaSha256 ?? null,
      input.mediaStoragePath ?? null,
      input.mediaStatus ?? null,
      input.waChannel ?? 'cloud_api',
    ];
    let insertedId = 0;
    const insertSql = `INSERT INTO whatsapp_messages (wamid,phone,direction,message_type,body,delivery_status,customer_id,phone_number_id,employee_id,conversation_id,reply_to_wamid,reply_to_message_id,reply_to_preview,media_id,media_mime_type,media_filename,media_size,media_sha256,media_storage_path,media_status,wa_channel) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
    if (input.wamid) {
      const result = await sql.run(insertSql + ' ON CONFLICT(wamid) DO NOTHING', values);
      if (result.changes <= 0) {
        const existing = await sql.get<Row>(`SELECT ${SELECT_COLS} FROM whatsapp_messages WHERE wamid=?`, [input.wamid]);
        if (existing) {
          if (existing.conversation_id === null || existing.conversation_id === undefined) {
            await sql.run('UPDATE whatsapp_messages SET conversation_id=? WHERE id=?', [conversation.id, existing.id]);
            return { message: shape({ ...existing, conversation_id: conversation.id }), inserted: false };
          }
          return { message: shape(existing), inserted: false };
        }
      }
    } else {
      insertedId = await sql.insert(insertSql, values);
    }
    const row = input.wamid
      ? await sql.get<Row>(`SELECT ${SELECT_COLS} FROM whatsapp_messages WHERE wamid=?`, [input.wamid])
      : await sql.get<Row>(`SELECT ${SELECT_COLS} FROM whatsapp_messages WHERE id=?`, [insertedId]);
    if (!row) throw new Error('WHATSAPP_MESSAGE_NOT_SAVED');
    await whatsappConversations.touch(conversation.id);
    return { message: shape(row), inserted: true };
  },
  async record(input: WhatsAppRecordInput) {
    const result = await this.recordIfNew(input);
    return result.message;
  },
  async updateMedia(id: number, patch: { mediaStoragePath?: string | null; mediaStatus?: string | null; mediaSha256?: string | null; mediaMimeType?: string | null; mediaFilename?: string | null; mediaSize?: number | null }) {
    const sets: string[] = [];
    const params: SqlParam[] = [];
    for (const [col, value] of Object.entries({
      media_storage_path: patch.mediaStoragePath,
      media_status: patch.mediaStatus,
      media_sha256: patch.mediaSha256,
      media_mime_type: patch.mediaMimeType,
      media_filename: patch.mediaFilename,
      media_size: patch.mediaSize,
    })) {
      if (value !== undefined) { sets.push(`${col}=?`); params.push(value as SqlParam); }
    }
    if (!sets.length) return this.getById(id);
    params.push(id);
    await sql.run(`UPDATE whatsapp_messages SET ${sets.join(', ')} WHERE id=?`, params);
    return this.getById(id);
  },
  async listForConversation(conversationId: number, customerPhone: string, limit = 300) {
    const safeLimit = Math.min(Math.max(Number(limit) || 300, 1), 300);
    const variants = whatsappPhoneVariants(customerPhone);
    const compactPhone = compactPhoneSql();
    const legacy = variants.length
      ? ` OR (conversation_id IS NULL AND ${compactPhone} IN (${variants.map(() => '?').join(',')}))`
      : '';
    const rows = await sql.all<Row>(
      `SELECT ${SELECT_COLS} FROM whatsapp_messages WHERE conversation_id=?${legacy} ORDER BY id DESC LIMIT ?`,
      [conversationId, ...variants, safeLimit],
    );
    return rows.map(shape);
  },
  async list(filters: { phone?: string; phoneNumberId?: string | null; conversationId?: number; conversationIds?: number[]; limit?: number } = {}) {
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 300);
    const variants = filters.phone ? whatsappPhoneVariants(filters.phone) : [];
    const compactPhone = compactPhoneSql();
    const where: string[] = [];
    const params: SqlParam[] = [];
    if (filters.conversationId !== undefined && filters.conversationId !== null) {
      where.push('conversation_id=?'); params.push(filters.conversationId);
    }
    if (filters.conversationIds) {
      // An empty scope returns no rows. NULL conversation_id is excluded too:
      // legacy unattributed messages are never guessed to belong to a seller.
      if (!filters.conversationIds.length) where.push('1=0');
      else where.push(`conversation_id IN (${filters.conversationIds.map(() => '?').join(',')})`);
      params.push(...filters.conversationIds);
    }
    if (variants.length) { where.push(`${compactPhone} IN (${variants.map(() => '?').join(',')})`); params.push(...variants); }
    if (filters.phoneNumberId !== undefined) {
      if (filters.phoneNumberId === null) where.push('phone_number_id IS NULL');
      else { where.push('phone_number_id=?'); params.push(filters.phoneNumberId); }
    }
    const rows = await sql.all<Row>(`SELECT ${SELECT_COLS} FROM whatsapp_messages${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`, [...params, limit]);
    return rows.map(shape);
  }
};
