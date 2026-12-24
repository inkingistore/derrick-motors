import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { expect, type APIRequestContext, type Page } from '@playwright/test';

export const ADMIN_PASSWORD = '11223344';
export const OWNER_EMAIL = process.env.OWNER_EMAIL || 'dericmuhirwa@gmail.com';
export const QA_EMPLOYEE = {
  fullName: 'QA Sales Agent',
  email: 'qa.sales.e2e@example.com',
  password: 'QaSalesPass!12345',
  role: 'sales' as const,
};
export const QA_CUSTOMER = {
  name: 'QA Inbox Customer',
  phone: '+250700000777',
  email: 'qa.inbox.customer@example.com',
};

const dbPath = path.resolve(process.cwd(), 'data', 'e2e-test.sqlite');

export function openDb() {
  return new DatabaseSync(dbPath);
}

export async function waitForHealth(request: APIRequestContext) {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await request.get('/api/health');
      if (res.ok()) return;
    } catch {}
    await new Promise(r => setTimeout(r, 1000));
  }
  throw new Error('Server health check did not pass');
}

export async function ensureSeedData(request: APIRequestContext) {
  await waitForHealth(request);

  // Login as admin
  const login = await request.post('/api/admin/login', { data: { password: ADMIN_PASSWORD } });
  expect(login.ok()).toBeTruthy();

  // Create QA employee if missing
  const employeesRes = await request.get('/api/admin/employees');
  expect(employeesRes.ok()).toBeTruthy();
  const employeesData = await employeesRes.json();
  const existing = (employeesData.employees || []).find((e: any) => e.email === QA_EMPLOYEE.email);
  let employeeId = existing?.id;
  if (!employeeId) {
    const create = await request.post('/api/admin/employees', {
      data: {
        fullName: QA_EMPLOYEE.fullName,
        email: QA_EMPLOYEE.email,
        phone: null,
        role: QA_EMPLOYEE.role,
        password: QA_EMPLOYEE.password,
      },
    });
    expect(create.status()).toBe(201);
    const created = await create.json();
    employeeId = created.employee.id;
  }

  // Seed customer + conversation + messages directly in sqlite (no public create-conversation API)
  if (!fs.existsSync(dbPath)) throw new Error(`Test DB not found at ${dbPath}`);
  const db = openDb();
  try {
    const now = new Date().toISOString();
    // customer
    let cust = db.prepare('SELECT id, public_id, name, phone FROM customers WHERE phone = ?').get(QA_CUSTOMER.phone) as any;
    if (!cust) {
      const publicId = `QA-E2E-CUST-${Date.now()}`;
      const nameKey = QA_CUSTOMER.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      db.prepare(`INSERT INTO customers (public_id, name, name_key, phone, email, status, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(publicId, QA_CUSTOMER.name, nameKey, QA_CUSTOMER.phone, QA_CUSTOMER.email, 'active', now, now);
      cust = db.prepare('SELECT id, public_id, name, phone FROM customers WHERE phone = ?').get(QA_CUSTOMER.phone) as any;
    }

    // conversation
    let conv = db.prepare('SELECT id, public_id FROM whatsapp_conversations WHERE customer_phone = ?').get(QA_CUSTOMER.phone) as any;
    if (!conv) {
      const publicId = `QA-E2E-CONV-${Date.now()}`;
      const r = db.prepare(`INSERT INTO whatsapp_conversations (public_id, customer_id, customer_phone, status, handling_mode, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?)`).run(publicId, cust.id, QA_CUSTOMER.phone, 'open', 'ai', now, now);
      conv = db.prepare('SELECT id, public_id FROM whatsapp_conversations WHERE id = ?').get(r.lastInsertRowid) as any;
    }

    const msgCount = Number((db.prepare('SELECT COUNT(*) as c FROM whatsapp_messages WHERE conversation_id = ?').get(conv.id) as any).c);
    if (msgCount === 0) {
      const ins = db.prepare(`INSERT INTO whatsapp_messages (conversation_id, wamid, phone, direction, message_type, body, delivery_status, customer_id, created_at)
        VALUES (?,?,?,?,?,?,?,?,?)`);
      ins.run(conv.id, `wamid.qa.e2e.in.${Date.now()}`, QA_CUSTOMER.phone, 'inbound', 'text', 'Hello, I am interested in a hybrid SUV.', 'received', cust.id, now);
      ins.run(conv.id, `wamid.qa.e2e.out.${Date.now()}`, QA_CUSTOMER.phone, 'outbound', 'text', 'Welcome to Derrick Motors. How can we assist you today?', 'sent', cust.id, now);
    }

    return { employeeId: Number(employeeId), conversationId: Number(conv.id), customerId: Number(cust.id) };
  } finally {
    db.close();
  }
}

export async function loginAsAdmin(page: Page) {
  await page.goto('/admin/#/whatsapp');
  // If already authenticated, dashboard will be visible
  const dashboard = page.locator('#dashboard');
  const password = page.locator('#password');
  await Promise.race([
    dashboard.waitFor({ state: 'visible' }).catch(() => null),
    password.waitFor({ state: 'visible' }).catch(() => null),
  ]);
  if (await dashboard.isVisible().catch(() => false)) return;
  await page.locator('#employeeEmail').fill(OWNER_EMAIL);
  await password.fill(ADMIN_PASSWORD);
  await page.locator('#loginBtn').click();
  await dashboard.waitFor({ state: 'visible', timeout: 15000 });
}

export async function openWhatsAppInbox(page: Page) {
  // If already logged in, just navigate
  if (!(await page.locator('#dashboard').isVisible().catch(() => false))) {
    await loginAsAdmin(page);
  }
  await page.goto('/admin/#/whatsapp');
  await page.locator('#view-whatsapp').waitFor({ state: 'visible' });
}

export async function captureViewportScreenshot(page: Page, name: string, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(300); // allow layout settle
  await page.screenshot({ path: `test-results/screenshots/${name}-${width}x${height}.png`, fullPage: true });
}
