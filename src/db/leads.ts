import { db } from './connection';
import type { Lead } from '../types';

export const leads = {
  all(): Lead[] {
    const rows = db.prepare('SELECT id, data FROM leads ORDER BY id').all() as { id: number; data: string }[];
    return rows.map((row) => ({ ...JSON.parse(row.data), id: row.id }));
  },
  add(lead: Omit<Lead, 'id'>): Lead {
    const r = db.prepare('INSERT INTO leads (data) VALUES (?)').run(JSON.stringify(lead));
    return { ...lead, id: Number(r.lastInsertRowid) };
  },
  count(): number {
    return Number((db.prepare('SELECT COUNT(*) AS n FROM leads').get() as { n: number | bigint }).n);
  },
};