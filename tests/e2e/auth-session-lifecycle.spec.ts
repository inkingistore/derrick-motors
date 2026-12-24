import { test, expect } from '@playwright/test';
import { ADMIN_PASSWORD, OWNER_EMAIL, ensureSeedData } from './helpers';

const EMP = {
  fullName: 'Auth Lifecycle QA',
  email: 'auth.lifecycle.qa@example.com',
  role: 'finance_operations' as const,
  password: 'AuthQaPass!12345',
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
  await ensureSeedData(request);
  const login = await request.post('/api/admin/login', { data: { password: ADMIN_PASSWORD } });
  expect(login.ok()).toBeTruthy();
  const list = await request.get('/api/admin/employees');
  const body = await list.json();
  const existing = (body.employees || []).find((e: any) => e.email === EMP.email);
  if (!existing) {
    const res = await request.post('/api/admin/employees', {
      data: { fullName: EMP.fullName, email: EMP.email, role: EMP.role, password: EMP.password, department: 'Finance & Operations', position: 'QA Analyst' },
    });
    expect(res.status()).toBe(201);
  } else {
    await request.patch(`/api/admin/employees/${existing.id}/status`, { data: { status: 'active' } });
  }
});

test('owner login controls, session monitoring and genuine logout', async ({ page }) => {
  await page.goto('/admin/');
  await expect(page.locator('#loginScreen')).toBeVisible();
  await expect(page.locator('#employeeEmail')).toBeVisible();
  await expect(page.locator('#rememberSession')).toBeChecked();

  // Unified email + password form with show/hide password
  await page.locator('#employeeEmail').fill(OWNER_EMAIL);
  await page.locator('#password').fill(ADMIN_PASSWORD);
  await expect(page.locator('#password')).toHaveAttribute('type', 'password');
  await page.locator('#togglePassword').click();
  await expect(page.locator('#password')).toHaveAttribute('type', 'text');
  await page.locator('#togglePassword').click();
  await expect(page.locator('#password')).toHaveAttribute('type', 'password');

  // Forgot password opens verified recovery without exposing credentials
  await page.locator('#forgotPasswordBtn').click();
  await expect(page.locator('#recoveryPanel')).toBeVisible();
  await expect(page.locator('#recoveryEmail')).toHaveValue(OWNER_EMAIL);
  await page.locator('#recoveryBackBtn').click();
  await expect(page.locator('#loginForm')).toBeVisible();

  await page.locator('#loginBtn').click();
  await expect(page.locator('#dashboard')).toBeVisible();
  await expect(page.locator('a[data-view="sessions"]')).toBeVisible();

  // Sessions & Devices view renders real device/browser details and login history
  await page.locator('a[data-view="sessions"]').click();
  await expect(page.locator('#view-sessions')).toBeVisible();
  await expect(page.locator('#sessionRows')).not.toContainText('Loading sessions');
  await expect(page.locator('#sessionRows')).toContainText('This device');
  await expect(page.locator('#sessionRows')).toContainText(/Windows|Linux|macOS|Unknown/);
  await expect(page.locator('#loginEventRows')).toContainText('Success');

  const api = page.context().request;
  const me = await api.get('/api/admin/me');
  expect((await me.json()).isAdmin).toBe(true);

  await page.locator('#logoutBtn').click();
  await expect(page.locator('#loginScreen')).toBeVisible();
  // The cookie jar is cleared, so even direct API replay with the old token fails
  const after = await api.get('/api/admin/sessions');
  expect(after.status()).toBe(401);
});

test('employee login, role-based workspace, My Devices, and logout revocation', async ({ page }) => {
  await page.goto('/admin/');
  await expect(page.locator('#employeeEmail')).toBeVisible();
  await expect(page.locator('#loginHelpText')).toContainText('registered email and password');

  await page.locator('#forgotPasswordBtn').click();
  await expect(page.locator('#recoveryPanel')).toBeVisible();
  await page.locator('#recoveryBackBtn').click();

  // Wrong password is rejected clearly
  await page.locator('#employeeEmail').fill(EMP.email);
  await page.locator('#password').fill('wrong-password');
  await page.locator('#loginBtn').click();
  await expect(page.locator('#loginError')).toContainText('Invalid employee credentials');

  await page.locator('#password').fill(EMP.password);
  await page.locator('#loginBtn').click();
  await expect(page.locator('#dashboard')).toBeVisible();

  // Role-based landing: employee workspace with combined Finance & Operations access
  await expect(page.locator('a[data-view="sessions"]')).toBeHidden();
  await expect(page.locator('a[data-view="employees"]')).toBeHidden();
  await expect(page.locator('a[data-view="finance"]')).toBeVisible();
  await expect(page.locator('a[data-view="tasks"]')).toBeVisible();
  await expect(page.locator('#myDevicesBtn')).toBeVisible();

  const api = page.context().request;
  const me = await (await api.get('/api/admin/me')).json();
  expect(me.employee.email).toBe(EMP.email);
  expect(me.employee.role).toBe('finance_operations');
  expect(me.permissions).toContain('finance.read');
  expect(me.permissions).toContain('tasks.read');
  expect((await api.get('/api/finance/summary')).status()).toBe(200);
  expect((await api.get('/api/tasks')).status()).toBe(200);
  expect((await api.get('/api/admin/sessions')).status()).toBe(403);

  // My Devices lists the active session and "sign out all" ends it server-side
  await page.locator('#myDevicesBtn').click();
  await expect(page.locator('#myDevicesList')).toContainText('this device');
  const cookieBefore = await page.context().cookies();
  const sessionCookie = cookieBefore.find((c) => c.name === 'admin_session');
  expect(sessionCookie).toBeTruthy();

  await page.locator('#myDevicesRevokeAll').click();
  await expect(page.locator('#loginScreen')).toBeVisible();

  // Replaying the captured signed cookie cannot restore the revoked session
  const replay = await api.get('/api/tasks', {
    headers: { Cookie: `admin_session=${sessionCookie!.value}` },
  });
  expect(replay.status()).toBe(401);

  // Manual logout also terminates the session server-side
  await expect(page.locator('#employeeEmail')).toBeVisible();
  await page.locator('#employeeEmail').fill(EMP.email);
  await page.locator('#password').fill(EMP.password);
  await page.locator('#loginBtn').click();
  await expect(page.locator('#dashboard')).toBeVisible();
  const cookie2 = (await page.context().cookies()).find((c) => c.name === 'admin_session');
  await page.locator('#logoutBtn').click();
  await expect(page.locator('#loginScreen')).toBeVisible();
  const replay2 = await api.get('/api/tasks', {
    headers: { Cookie: `admin_session=${cookie2!.value}` },
  });
  expect(replay2.status()).toBe(401);
});
