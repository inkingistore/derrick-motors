import { sql } from './connection';
import type { SqlParam } from './base';
import type { CoexistenceContactRef } from '../services/whatsapp-coexistence';

/**
 * Opaque coexistence contact map: Meta user/BSUID -> WhatsApp ID.
 * Only identifiers from Meta's `smb_app_state_sync` are stored; no contact
 * names, phone-book contents, or message bodies are persisted here.
 */
export const whatsappBusinessAppContacts = {
  async upsertMany(phoneNumberId: string, contacts: CoexistenceContactRef[]) {
    for (const contact of contacts) {
      if (!contact.userId || contact.action === 'remove') continue;
      const params: SqlParam[] = [
        phoneNumberId,
        contact.userId,
        contact.parentUserId,
        contact.waId,
        contact.action === 'add' ? 'add' : 'unknown',
      ];
      await sql.run(
        `INSERT INTO whatsapp_business_app_contacts (phone_number_id,user_id,parent_user_id,wa_id,action,updated_at)
         VALUES (?,?,?,?,?,${sql.nowExpr})
         ON CONFLICT(phone_number_id,user_id) DO UPDATE SET
           parent_user_id=excluded.parent_user_id,
           wa_id=excluded.wa_id,
           action=excluded.action,
           updated_at=${sql.nowExpr}`,
        params,
      );
    }
  },
  async findWaId(phoneNumberId: string, userId: string | null | undefined): Promise<string | null> {
    if (!userId) return null;
    const row = await sql.get<{ wa_id: string | null }>(
      'SELECT wa_id FROM whatsapp_business_app_contacts WHERE phone_number_id=? AND user_id=?',
      [phoneNumberId, userId],
    );
    return row?.wa_id ?? null;
  },
  /** Remove revoked contact mappings; only opaque Meta user IDs are used. */
  async removeMany(phoneNumberId: string, contacts: CoexistenceContactRef[]) {
    for (const contact of contacts) {
      if (!contact.userId || contact.action !== 'remove') continue;
      await sql.run(
        'DELETE FROM whatsapp_business_app_contacts WHERE phone_number_id=? AND user_id=?',
        [phoneNumberId, contact.userId],
      );
    }
  },
};
