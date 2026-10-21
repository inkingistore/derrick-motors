/**
 * Drives Step A through the real HTTP API of the ISOLATED verification server.
 *
 * This is not a unit test; it is an end-to-end check against a running server on
 * an isolated SQLite database. It signs in as admin, reads the public inventory,
 * links a unit to an existing listing, and proves the inventory is unchanged.
 *
 * It refuses to run against anything but localhost so it can never be pointed at
 * a deployed instance by accident.
 *
 * PREREQUISITE — a live isolated server, not an offline check. This script speaks
 * HTTP, so it needs `node tools/verify-server.mjs <env-file>` running on
 * `http://localhost:3122` (override with `PROBE_BASE`) first. With no server it
 * exits 1 with `ECONNREFUSED`, which means "no server", not "check failed".
 * It is therefore NOT part of `npm test` and cannot be counted as passing until
 * run against that server.
 *
 * Usage: node tools/probe-step-a.mjs
 */
const BASE = process.env.PROBE_BASE || 'http://localhost:3122';
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE)) {
  throw new Error(`refusing to probe a non-local address: ${BASE}`);
}

let cookie = '';
async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.getSetCookie?.() ?? [];
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

const login = await call('POST', '/api/admin/login', { password: 'crm-verify-admin' });
console.log('login:', login.status);

// Snapshot the public inventory BEFORE any link.
const carsBefore = await call('GET', '/api/cars');

// Find the model created through the UI, so the unit belongs to a real model.
const models = await call('GET', '/api/crm/vehicle-models');
const model = models.json.models?.[0];
if (!model) throw new Error('no vehicle model found — create one in the UI first');

// The listing the picker offered first.
const listings = await call('GET', '/api/crm/listings');
const target = listings.json.listings?.[0];
console.log('listing chosen:', target?.id, target?.name);

const created = await call('POST', '/api/crm/physical-vehicles', {
  modelId: model.id,
  carsId: target.id,
  vin: 'LC0C74C44P0000001',
});
console.log('create vehicle:', created.status, 'carsId =', created.json.vehicle?.carsId);

const reloaded = await call('GET', `/api/crm/physical-vehicles/${created.json.vehicle.id}`);
console.log('read back carsId:', reloaded.json.vehicle?.carsId);

// Clear the link, then set it again, to prove update works both ways.
const cleared = await call('PUT', `/api/crm/physical-vehicles/${created.json.vehicle.id}`, { carsId: null });
console.log('clear link:', cleared.status, 'carsId =', cleared.json.vehicle?.carsId);
const relinked = await call('PUT', `/api/crm/physical-vehicles/${created.json.vehicle.id}`, { carsId: target.id });
console.log('re-link:', relinked.status, 'carsId =', relinked.json.vehicle?.carsId);

// Reject things that identify nothing.
for (const bad of [0, -1, 1.5]) {
  const r = await call('POST', '/api/crm/physical-vehicles', { modelId: model.id, carsId: bad });
  console.log(`reject carsId=${bad}:`, r.status);
}

// The inventory must be byte-identical.
const carsAfter = await call('GET', '/api/cars');
const same = JSON.stringify(carsBefore.json) === JSON.stringify(carsAfter.json);
console.log('inventory unchanged:', same);

// The activity log must record the link.
const events = await call('GET', '/api/crm/activity');
const created_event = events.json.events?.find((e) => e.action === 'physical_vehicle_created');
console.log('activity detail has carsId:', created_event?.detailJson);
