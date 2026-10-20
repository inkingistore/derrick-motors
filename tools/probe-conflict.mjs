// Reads the exact HTTP status + body of the one-active-offer conflict.
const base = 'http://localhost:3122';

const login = await fetch(`${base}/api/admin/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ password: 'crm-verify-admin' }),
});
const cookie = login.headers.getSetCookie?.() ?? [];
const session = cookie.map((c) => c.split(';')[0]).join('; ');

const res = await fetch(`${base}/api/crm/dealer-offers/2/activate`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Cookie: session },
  body: '{}',
});

console.log('STATUS:', res.status);
console.log('BODY:', JSON.stringify(await res.json()));
