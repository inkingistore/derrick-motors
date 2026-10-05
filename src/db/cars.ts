import { db, rowToObj } from './connection';
import type { Car } from '../types';

interface CarRow {
  id: number;
  data: string;
}

export const cars = {
  all(): Car[] {
    const rows = db.prepare('SELECT id, data FROM cars ORDER BY id').all() as unknown as CarRow[];
    return rows.map((row): Car => rowToObj<Omit<Car, 'id'>>(row) as Car);
  },
  get(id: number): Car | null {
    return rowToObj<Omit<Car, 'id'>>(db.prepare('SELECT id, data FROM cars WHERE id = ?').get(id) as CarRow | undefined) as Car | null;
  },
  nextId(): number {
    const r = db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM cars').get() as { m: number | bigint };
    return Number(r.m) + 1;
  },
  insert(car: Car): Car {
    const id = car.id != null ? Number(car.id) : this.nextId();
    const { id: _ignored, ...rest } = car;
    db.prepare('INSERT INTO cars (id, data) VALUES (?, ?)').run(id, JSON.stringify(rest));
    return { ...rest, id };
  },
  update(id: number, car: Car): Car | null {
    const { id: _ignored, ...rest } = car;
    const r = db.prepare('UPDATE cars SET data = ? WHERE id = ?').run(JSON.stringify(rest), id);
    return r.changes > 0 ? { ...rest, id: Number(id) } : null;
  },
  remove(id: number): void {
    db.prepare('DELETE FROM cars WHERE id = ?').run(id);
  },
};