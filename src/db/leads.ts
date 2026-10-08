import { sql } from './connection';
import type { Lead } from '../types';

export const leads = {
  async all(): Promise<Lead[]> {
    const rows = await sql.all<{ id: number; data: string }>('SELECT id, data FROM leads ORDER BY id');
    return rows.map((row) => ({ ...JSON.parse(row.data), id: row.id }));
  },
  async add(lead: Omit<Lead, 'id'>): Promise<Lead> {
    const id = await sql.insert('INSERT INTO leads (data) VALUES (?)', [JSON.stringify(lead)]);
    return { ...lead, id };
  },
  async count(): Promise<number> {
    const row = await sql.get<{ n: number | bigint }>('SELECT COUNT(*) AS n FROM leads');
    return Number(row?.n ?? 0);
  },
};
