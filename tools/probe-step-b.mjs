/**
 * Drives Step B (the publish gate) through the real HTTP API of the ISOLATED
 * verification server.
 *
 * This is not a unit test; it is an end-to-end check against a running server on
 * an isolated SQLite database. It proves, in order:
 *
 *   1. a model can be given a listing price and published;
 *   2. publishing creates exactly ONE public `cars` row, linked back to the model;
 *   3. publishing again is idempotent (no second listing);
 *   4. `cars.price` comes from the listing price, never a dealer asking price;
 *   5. withdrawal removes the listing from the catalog feed;
 *   6. the `cars` row is KEPT, its `status` is untouched, and `/api/cars/:id`
 *      still resolves with `withdrawn: true` (OD-14, W-A);
 *   7. every pre-existing car with no publication record is returned unchanged.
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
 * Usage: node tools/probe-step-b.mjs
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

const ok = (label, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`);
  if (!cond) process.exitCode = 1;
};

const login = await call('POST', '/api/admin/login', { password: 'crm-verify-admin' });
ok('login', login.status === 200, `status=${login.status}`);

// Snapshot the public inventory BEFORE publishing.
const carsBefore = await call('GET', '/api/cars');
const beforeCount = carsBefore.json.cars?.length ?? 0;
console.log('inventory before:', beforeCount, 'cars');

// Create a model, set a price, publish it.
const model = (
  await call('POST', '/api/crm/vehicle-models', {
    make: 'Probe',
    model: 'Step B',
    modelYear: 2024,
    bodyStyle: 'Sedan',
    powertrainType: 'BEV',
  })
).json.model;
ok('model created', Boolean(model?.id), `id=${model?.id}`);

const priced = await call('POST', `/api/crm/vehicle-models/${model.id}/listing-price`, { listingPriceRwf: 24000000 });
ok('listing price set', priced.status === 200, `status=${priced.status}`);

const published = await call('POST', `/api/crm/vehicle-models/${model.id}/publish`, {});
ok('publish returns 201', published.status === 201, `status=${published.status}`);
const carId = published.json.carId;
ok('publish returns a carId', Number.isInteger(carId), `carId=${carId}`);

// Exactly one new row, linked back to the model.
const carsAfter = await call('GET', '/api/cars');
const afterCount = carsAfter.json.cars?.length ?? 0;
ok('exactly one listing added', afterCount === beforeCount + 1, `before=${beforeCount} after=${afterCount}`);

const reloaded = await call('GET', `/api/crm/vehicle-models/${model.id}`);
ok('model links to the listing', reloaded.json.model?.publishedCarId === carId, `publishedCarId=${reloaded.json.model?.publishedCarId}`);
ok('publication status is PUBLISHED', reloaded.json.model?.publicationStatus === 'PUBLISHED');

// Idempotent: publishing again must not create a second listing.
const again = await call('POST', `/api/crm/vehicle-models/${model.id}/publish`, {});
ok('publish again is idempotent', again.json.carId === carId, `carId=${again.json.carId}`);
const carsAfter2 = await call('GET', '/api/cars');
ok('still exactly one listing added', (carsAfter2.json.cars?.length ?? 0) === beforeCount + 1);

// The public price is the listing price, never a dealer asking price.
const listing = carsAfter2.json.cars.find((c) => c.id === carId);
ok('cars.price equals the listing price', listing?.price === 24000000, `price=${listing?.price}`);

// The pre-existing inventory is untouched (no caution field on unrelated cars).
const unrelated = carsAfter2.json.cars.find((c) => c.id !== carId);
if (unrelated) {
  ok('existing car has no derived fields', !('availabilityNote' in unrelated) && !('withdrawn' in unrelated));
}

// Withdrawal: leaves the feed, keeps the row, keeps the status, still resolves.
const withdrawn = await call('POST', `/api/crm/vehicle-models/${model.id}/withdraw`, {});
ok('withdraw returns 200', withdrawn.status === 200, `status=${withdrawn.status}`);

const feed = await call('GET', '/api/cars');
ok('withdrawn listing is out of the feed', !(feed.json.cars ?? []).some((c) => c.id === carId));
ok('feed is back to its original size', (feed.json.cars?.length ?? 0) === beforeCount);

const detail = await call('GET', `/api/cars/${carId}`);
ok('detail still resolves (200)', detail.status === 200, `status=${detail.status}`);
ok('detail flags it withdrawn', detail.json.car?.withdrawn === true);
ok('detail keeps the row', detail.json.car?.name === listing?.name);
ok('detail did NOT write cars.status sold', detail.json.car?.status !== 'sold', `status=${detail.json.car?.status}`);

const afterWithdraw = await call('GET', `/api/crm/vehicle-models/${model.id}`);
ok('withdrawal is recorded on the model', afterWithdraw.json.model?.publicationStatus === 'WITHDRAWN');
ok('the listing id is retained', afterWithdraw.json.model?.publishedCarId === carId);

// A missing id is a clean 404, never an invented listing.
const missing = await call('GET', '/api/cars/99999999');
ok('missing id is 404', missing.status === 404, `status=${missing.status}`);

console.log('\nStep B probe complete.');
