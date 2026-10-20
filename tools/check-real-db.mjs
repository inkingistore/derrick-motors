import { DatabaseSync } from 'node:sqlite';

const d = new DatabaseSync('data/db.sqlite');
const tables = d
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
  .all()
  .map((r) => r.name);
const crm = tables.filter((n) =>
  /^(dealers|vehicle_models|physical_vehicles|dealer_offers|offer_photos|activity_events)$/.test(n)
);
console.log('REAL DB CRM tables:', crm.length ? crm.join(',') : 'NONE');
console.log('REAL DB cars rows:', d.prepare('SELECT COUNT(*) AS c FROM cars').get().c);
d.close();
