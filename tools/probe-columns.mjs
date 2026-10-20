import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.env.DB_PATH);
const cols = db.prepare('PRAGMA table_info(physical_vehicles)').all().map((r) => r.name);
console.log('physical_vehicles columns:', cols.join(', '));
console.log('has cars_id:', cols.includes('cars_id'));
db.close();
