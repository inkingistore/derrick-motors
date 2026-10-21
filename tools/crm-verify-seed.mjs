/**
 * Seeds a handful of public `cars` rows into the ISOLATED verification database.
 *
 * Step A's "choose an existing website listing" picker reads the public
 * inventory. The isolated verification database starts empty, so without a few
 * rows there would be nothing to pick and the screen could not be exercised.
 *
 * Guarded exactly like `crm-verify-schema.mjs`: it refuses to touch the repo's
 * `data/db.sqlite`. These rows are throwaway fixtures, not real inventory.
 *
 * Usage (from the project root):
 *   $env:DB_PATH='...\Temp\opencode\crm-verify.sqlite'; node tools/crm-verify-seed.mjs
 */
import { DatabaseSync } from 'node:sqlite';

const dbPath = process.env.DB_PATH;
if (!dbPath) throw new Error('DB_PATH must be set');

if (/[\\/]derrick-motors[\\/]data[\\/]/i.test(dbPath)) {
  throw new Error(`refusing to seed the repo database: ${dbPath}`);
}

const cars = [
  { name: 'BYD Atto 3', category: 'SUV', price: 42000000, year: 2024, status: 'available', brand: 'BYD' },
  { name: 'BYD Dolphin', category: 'Hatchback', price: 29000000, year: 2024, status: 'available', brand: 'BYD' },
  { name: 'Tesla Model 3', category: 'Sedan', price: 55000000, year: 2023, status: 'reserved', brand: 'Tesla' },
  { name: 'Nissan Leaf', category: 'Hatchback', price: 21000000, year: 2022, status: 'available', brand: 'Nissan' },
  { name: 'Hyundai Ioniq 5', category: 'SUV', price: 61000000, year: 2024, status: 'sold', brand: 'Hyundai' },
];

const db = new DatabaseSync(dbPath);
const insert = db.prepare('INSERT INTO cars (data) VALUES (?)');
for (const car of cars) insert.run(JSON.stringify(car));

const count = db.prepare('SELECT COUNT(*) AS n FROM cars').get().n;
console.log(`seeded cars: ${count} in ${dbPath}`);
db.close();
