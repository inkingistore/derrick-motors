// End-to-end smoke test for the new car site.
const assert = require("assert");
const { spawn } = require("child_process");
const path = require("path");

const ROOT = __dirname;
const PORT = 3999;
const BASE = `http://localhost:${PORT}`;
const fs = require("fs");
const CARS_FILE = path.join(ROOT, "data", "cars.json");
const CARS_BACKUP = path.join(ROOT, "data", "cars.json.smoketest.bak");
const LEADS_FILE = path.join(ROOT, "data", "leads.json");
const LEADS_BACKUP = path.join(ROOT, "data", "leads.json.smoketest.bak");

async function main() {
  // Preserve real inventory for restore after the test.
  if (fs.existsSync(CARS_FILE)) fs.copyFileSync(CARS_FILE, CARS_BACKUP);
  if (fs.existsSync(LEADS_FILE)) fs.copyFileSync(LEADS_FILE, LEADS_BACKUP);
  let killed = false;
  const kill = () => { if (!killed) { killed = true; try { child.kill(); } catch {} } };
  process.on("exit", () => {
    if (fs.existsSync(CARS_BACKUP)) fs.copyFileSync(CARS_BACKUP, CARS_FILE);
    if (fs.existsSync(LEADS_BACKUP)) fs.copyFileSync(LEADS_BACKUP, LEADS_FILE);
    else try { fs.unlinkSync(LEADS_FILE); } catch {}
  });
  // 1. Boot server with test env
  const child = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), ADMIN_PASSWORD: "testpass", SESSION_SECRET: "testsecret", DB_PATH: ":memory:" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  await new Promise((r) => setTimeout(r, 2500));

  // Health
  let res = await fetch(`${BASE}/api/health`);
  assert.strictEqual(res.status, 200, "health should be 200");
  const health = await res.json();
  console.log("[OK] health ->", health.service);

  // Public page
  res = await fetch(`${BASE}/`);
  assert.strictEqual(res.status, 200);
  console.log("[OK] home page");

  // Cars API
  res = await fetch(`${BASE}/api/cars`);
  const carsData = await res.json();
  console.log("[OK] /api/cars has", carsData.cars.length, "cars");

  // Admin login
  res = await fetch(`${BASE}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "testpass" }),
  });
  assert.strictEqual(res.status, 200, "admin login");
  const cookies = res.headers.get("set-cookie") || "";
  console.log("[OK] admin login");

  // Scraper endpoint with mocked fetch (can't rely on external sites)
  // We test the module directly instead.
  const scraper = require("./src/scraper");
  const html = `<html><head><title>Kigali Car Dealers - Toyota Camry 2020</title>
    <script type="application/ld+json">[{"@type":"Product","name":"Toyota Camry 2020","offers":{"price":"15000000","priceCurrency":"RWF"},"image":"https://example.com/camry.jpg"}]</script></head><body></body></html>`;
  const origFetch = global.fetch;
  global.fetch = async () => ({ ok: true, text: async () => html });
  const scan = await scraper.scanCarUrl("https://example.com/used-cars");
  global.fetch = origFetch;
  assert.ok(scan.cars.length >= 1, "scraper should find cars");
  console.log("[OK] scraper found", scan.cars.length, "cars ->", scan.cars[0].name);

  // Import endpoint (authenticated)
  res = await fetch(`${BASE}/api/scrape/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookies },
    body: JSON.stringify({ items: scan.cars }),
  });
  assert.strictEqual(res.status, 201, "import should create cars");
  const importData = await res.json();
  console.log("[OK] imported", importData.imported, "cars");

  // Verify import persisted
  res = await fetch(`${BASE}/api/cars`);
  const after = await res.json();
  assert.ok(after.cars.length > carsData.cars.length, "cars count should increase");
  console.log("[OK] cars after import:", after.cars.length);

  // AI enrich endpoint: without API key it should respond 500 with a clear error, but let's just ensure route exists
  res = await fetch(`${BASE}/api/ai/enrich`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookies },
    body: JSON.stringify({ cars: [] }),
  });
  console.log("[INFO] /api/ai/enrich with no key ->", res.status, "(expected 500 if no GEMINI key set)");

  // Leads endpoint
  res = await fetch(`${BASE}/api/leads`, { headers: { Cookie: cookies } });
  assert.strictEqual(res.status, 200);
  let leads = await res.json();
  console.log("[OK] /api/leads ->", leads.leads.length, "leads");

  // Public lead POST (contact form, no auth)
  res = await fetch(`${BASE}/api/leads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Jean Test", phone: "0788123456", interest: "Toyota Camry" }),
  });
  assert.strictEqual(res.status, 201, "lead POST should succeed");
  console.log("[OK] /api/leads POST saved a lead");

  res = await fetch(`${BASE}/api/leads`, { headers: { Cookie: cookies } });
  leads = await res.json();
  assert.strictEqual(leads.leads.length, 1, "lead should persist");
  console.log("[OK] lead persisted:", leads.leads[0].name);

  // Chat endpoint without key returns 500 but should be routed
  res = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "hello" }] }),
  });
  console.log("[INFO] /api/chat without key ->", res.status, "(expected 5xx = route wired, needs GEMINI key to work live)");

  child.kill();
  console.log("\n=== ALL SMOKE TESTS DONE ===");
  // Restore the real inventory and leads.
  if (fs.existsSync(CARS_BACKUP)) fs.copyFileSync(CARS_BACKUP, CARS_FILE);
  if (fs.existsSync(LEADS_BACKUP)) fs.copyFileSync(LEADS_BACKUP, LEADS_FILE);
  else try { fs.unlinkSync(LEADS_FILE); } catch {}
  process.exit(0);
}

main().catch((e) => {
  console.error("TEST FAILED:", e.message);
  process.exit(1);
});