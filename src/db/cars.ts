import { sql, rowToObj } from './connection';
import type { Car } from '../types';

interface CarRow {
  id: number;
  data: string;
}

export const cars = {
  async all(): Promise<Car[]> {
    const rows = await sql.all<CarRow>('SELECT id, data FROM cars ORDER BY id');
    return rows.map((row): Car => rowToObj<Omit<Car, 'id'>>(row) as Car);
  },
  async get(id: number): Promise<Car | null> {
    const row = await sql.get<CarRow>('SELECT id, data FROM cars WHERE id = ?', [id]);
    return rowToObj<Omit<Car, 'id'>>(row) as Car | null;
  },
  async nextId(): Promise<number> {
    const r = await sql.get<{ m: number | bigint }>('SELECT COALESCE(MAX(id), 0) AS m FROM cars');
    return Number(r?.m ?? 0) + 1;
  },
  async insert(car: Car): Promise<Car> {
    const id = car.id != null ? Number(car.id) : await this.nextId();
    const { id: _ignored, ...rest } = car;
    await sql.run('INSERT INTO cars (id, data) VALUES (?, ?)', [id, JSON.stringify(rest)]);
    return { ...rest, id };
  },
  async update(id: number, car: Car): Promise<Car | null> {
    const { id: _ignored, ...rest } = car;
    const r = await sql.run('UPDATE cars SET data = ? WHERE id = ?', [JSON.stringify(rest), id]);
    return r.changes > 0 ? { ...rest, id: Number(id) } : null;
  },
  async remove(id: number): Promise<void> {
    await sql.run('DELETE FROM cars WHERE id = ?', [id]);
  },
};
