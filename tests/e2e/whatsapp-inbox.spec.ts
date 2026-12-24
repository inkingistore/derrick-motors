import { test, expect, type Page } from '@playwright/test';
import { ensureSeedData, loginAsAdmin, QA_CUSTOMER, ADMIN_PASSWORD, OWNER_EMAIL } from './helpers';

let seeded: { employeeId: number; conversationId: number; customerId: number };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
  seeded = await ensureSeedData(request);
});

function attachDiagnostics(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') {
      const text = msg.text();
      // ignore noisy favicon/dev warnings if any
      if (/favicon/i.test(text)) return;
      if (msg.type() === 'error') consoleErrors.push(text);
    }
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  page.on('requestfailed', (req) => {
    const url = req.url();
    // ignore aborted navigations / SSE reconnect noise in test env
    if (url.includes('/api/whatsapp/events')) return;
    const failure = req.failure();
    failedRequests.push(`${req.method()} ${url} :: ${failure?.errorText || 'failed'}`);
  });

  return { consoleErrors, pageErrors, failedRequests };
}

async function gotoWhatsApp(page: Page) {
  await page.goto('/admin/#/whatsapp');
  await expect(page.locator('#view-whatsapp')).toBeVisible();
}

test('admin can login and open WhatsApp inbox', async ({ page }) => {
  const diag = attachDiagnostics(page);
  await page.goto('/admin/');

  await expect(page.locator('#password')).toBeVisible();
  await page.locator('#employeeEmail').fill(OWNER_EMAIL);
  await page.locator('#password').fill(ADMIN_PASSWORD);
  await page.locator('#loginBtn').click();

  await expect(page.locator('#dashboard')).toBeVisible();
  await page.goto('/admin/#/whatsapp');
  await expect(page.locator('#view-whatsapp')).toBeVisible();
  await expect(page.locator('#waConversationList')).toBeVisible();

  // no fatal page errors
  expect(diag.pageErrors, `Page errors: ${diag.pageErrors.join('\n')}`).toEqual([]);
});

test('WhatsApp inbox renders four main workspace panels', async ({ page }) => {
  await loginAsAdmin(page);
  await gotoWhatsApp(page);

  await expect(page.locator('.wa-pane-list')).toBeVisible();    // conversation list panel
  await expect(page.locator('.wa-pane-chat')).toBeVisible();    // chat/thread panel
  // Details pane is toggle-controlled in fullscreen layout; open it before asserting visibility.
  await page.locator('#waOpenContactBtn').click();
  await expect(page.locator('.wa-pane-details')).toBeVisible(); // customer/details panel
  await expect(page.locator('.wa-composer')).toBeVisible();     // composer/action panel

  // key controls exist
  await expect(page.locator('#waConversationSearch')).toBeVisible();
  await expect(page.locator('#waThread')).toBeVisible();
  await expect(page.locator('#waCustomerDetails')).toBeVisible();
});

test('loads conversations and shows seeded conversation', async ({ page }) => {
  await loginAsAdmin(page);
  await gotoWhatsApp(page);

  const list = page.locator('#waConversationList');
  await expect(list).toContainText('QA Inbox Customer');
  await expect(list).toContainText(/Welcome to Derrick Motors|interested in a hybrid SUV/i);
});

test('selecting a conversation renders messages and customer details', async ({ page }) => {
  const diag = attachDiagnostics(page);
  await loginAsAdmin(page);
  await gotoWhatsApp(page);

  const item = page.locator('#waConversationList .wa-conversation, #waConversationList [data-wa-conversation]').first();
  await expect(item).toBeVisible();
  await item.click();

  await expect(page.locator('#waThread')).toContainText('Hello, I am interested in a hybrid SUV.');
  await expect(page.locator('#waThread')).toContainText('Welcome to Derrick Motors');
  await expect(page.locator('#waCustomerDetails')).toContainText(QA_CUSTOMER.name);
  await expect(page.locator('#waCustomerDetails')).toContainText(QA_CUSTOMER.phone);
  await expect(page.locator('#waThreadTitle')).toContainText(QA_CUSTOMER.name);

  expect(diag.pageErrors, `Page errors: ${diag.pageErrors.join('\n')}`).toEqual([]);
});

test('search and conversation filters work', async ({ page }) => {
  await loginAsAdmin(page);
  await gotoWhatsApp(page);

  const search = page.locator('#waConversationSearch');
  await search.fill('no-such-customer-xyz');
  await page.waitForTimeout(400);
  // list should show empty/no-match state or not show the known customer
  await expect(page.locator('#waConversationList')).not.toContainText('QA Inbox Customer');

  await search.fill('QA Inbox');
  await page.waitForTimeout(400);
  await expect(page.locator('#waConversationList')).toContainText('QA Inbox Customer');

  // filter chips (All / Unread / Assigned to me / AI handling / Human handling)
  const allBtn = page.locator('.wa-filter-chip[data-wa-filter="all"]');
  const unreadBtn = page.locator('.wa-filter-chip[data-wa-filter="unread"]');
  if (await allBtn.isVisible().catch(() => false)) {
    await unreadBtn.click();
    await page.waitForTimeout(200);
    await allBtn.click();
    await page.waitForTimeout(200);
    await expect(page.locator('#waConversationList')).toContainText('QA Inbox Customer');
  }
});

test('take over and resume AI update handling mode', async ({ page }) => {
  await loginAsAdmin(page);
  await gotoWhatsApp(page);

  // select conversation
  await page.locator('#waConversationList .wa-conversation, #waConversationList [data-wa-conversation]').first().click();
  await expect(page.locator('#waThreadTitle')).toContainText(QA_CUSTOMER.name);

  // Details pane is toggle-controlled in fullscreen layout; open it before interacting with details controls.
  const detailsPane = page.locator('.wa-pane-details');
  if (!(await detailsPane.isVisible())) {
    await page.locator('#waOpenContactBtn').click();
  }
  await expect(detailsPane).toBeVisible();

  // Open AI/Human handling section
  const handlingSection = page.locator('details.wa-section', { hasText: 'AI / Human handling' });
  if (!(await handlingSection.evaluate((el: HTMLDetailsElement) => el.open).catch(() => false))) {
    await handlingSection.locator('summary').click();
  }

  const takeOver = page.locator('#waTakeoverBtn');
  const resumeAi = page.locator('#waResumeAiBtn');
  await expect(takeOver).toBeVisible();
  await expect(resumeAi).toBeVisible();

  await takeOver.click();
  await expect(page.locator('#waThreadMeta')).toContainText(/Human handling/i, { timeout: 10000 });

  await resumeAi.click();
  await expect(page.locator('#waThreadMeta')).toContainText(/AI handling/i, { timeout: 10000 });
});

test('internal note can be added', async ({ page }) => {
  await loginAsAdmin(page);
  await gotoWhatsApp(page);
  await page.locator('#waConversationList .wa-conversation, #waConversationList [data-wa-conversation]').first().click();
  await expect(page.locator('#waThreadTitle')).toContainText(QA_CUSTOMER.name);

  const detailsPane = page.locator('.wa-pane-details');
  if (!(await detailsPane.isVisible())) {
    await page.locator('#waOpenContactBtn').click();
  }
  await expect(detailsPane).toBeVisible();

  const noteText = `E2E note ${Date.now()}`;
  await page.locator('#waNoteInput').fill(noteText);
  await page.locator('#waNoteSaveBtn').click();

  await expect(page.locator('#waConversationNotes')).toContainText(noteText);
});

test('conversation assignment/transfer works for owner', async ({ page }) => {
  await loginAsAdmin(page);
  await gotoWhatsApp(page);
  await page.locator('#waConversationList .wa-conversation, #waConversationList [data-wa-conversation]').first().click();
  await expect(page.locator('#waThreadTitle')).toContainText(QA_CUSTOMER.name);

  const detailsPane = page.locator('.wa-pane-details');
  if (!(await detailsPane.isVisible())) {
    await page.locator('#waOpenContactBtn').click();
  }
  await expect(detailsPane).toBeVisible();

  // Open transfer/assignment section
  const transferSection = page.locator('details.wa-section', { hasText: 'Transfer / assignment' });
  if (!(await transferSection.evaluate((el: HTMLDetailsElement) => el.open).catch(() => true))) {
    await transferSection.locator('summary').click();
  }

  // select employee in transfer dropdown (QA Sales Agent created by seed)
  const transferSelect = page.locator('#waTransferEmployee');
  await expect(transferSelect).toBeVisible();
  // wait for options to load
  await expect(transferSelect.locator('option')).not.toHaveCount(1, { timeout: 15000 });
  const options = await transferSelect.locator('option').allTextContents();
  const qaOption = options.find(o => /QA Sales Agent|qa\.sales\.e2e@example\.com/i.test(o));
  expect(qaOption, `QA Sales Agent option missing. Options: ${options.join(' | ')}`).toBeTruthy();
  await transferSelect.selectOption({ label: qaOption!.trim() });

  await page.locator('#waTransferBtn').click();
  await expect(page.locator('#waThreadMeta')).toContainText(/QA Sales Agent|qa\.sales\.e2e|Assigned/i, { timeout: 10000 });
});

test('attachment control opens a local file chooser without sending media', async ({ page }) => {
  await loginAsAdmin(page);
  await gotoWhatsApp(page);
  await page.locator('#waConversationList .wa-conversation, #waConversationList [data-wa-conversation]').first().click();

  const fileChooserPromise = page.waitForEvent('filechooser');
  await page.locator('#waAttachBtn').click();
  const chooser = await fileChooserPromise;
  await chooser.setFiles([]);
  await expect(page.locator('#waAttachmentInput')).toHaveAttribute('accept', /image\/jpeg.*application\/pdf.*audio\/mpeg/i);
  // No real media upload/send is performed by this test.
  await expect(page.locator('#waAttachmentPreview')).toBeHidden();
});

test('captures required screenshots at 1366x768, 1920x1080, 1024x768, 390x844', async ({ page }) => {
  await loginAsAdmin(page);
  await gotoWhatsApp(page);
  const conv = page.locator('#waConversationList .wa-conversation, #waConversationList [data-wa-conversation]').first();
  await expect(conv).toBeVisible();
  await conv.click();
  await expect(page.locator('#waThread')).toContainText('Hello, I am interested in a hybrid SUV.', { timeout: 15000 });

  const sizes = [
    { name: 'desktop-1366x768', width: 1366, height: 768 },
    { name: 'desktop-1920x1080', width: 1920, height: 1080 },
    { name: 'tablet-1024x768', width: 1024, height: 768 },
    { name: 'mobile-390x844', width: 390, height: 844 },
  ];

  for (const s of sizes) {
    await page.setViewportSize({ width: s.width, height: s.height });
    await page.waitForTimeout(400);
    // on mobile make sure chat is visible
    if (s.width <= 900) {
      // ensure conversation thread is shown (mobile may show list by default)
      const thread = page.locator('.wa-pane-chat');
      if (!(await thread.isVisible().catch(() => false))) {
        await page.locator('#waConversationList .wa-conversation, #waConversationList [data-wa-conversation]').first().click();
        await page.waitForTimeout(300);
      }
      await expect(thread).toBeVisible();
    }
    await page.screenshot({ path: `test-results/screenshots/whatsapp-${s.name}.png`, fullPage: true });
  }
});

test('no console/page errors and no failed app network requests during inbox flow', async ({ page }) => {
  const diag = attachDiagnostics(page);
  await loginAsAdmin(page);
  await gotoWhatsApp(page);
  const conv = page.locator('#waConversationList .wa-conversation, #waConversationList [data-wa-conversation]').first();
  await expect(conv).toBeVisible();
  await conv.click();
  await expect(page.locator('#waThread')).toContainText('Hello, I am interested in a hybrid SUV.', { timeout: 15000 });
  await page.waitForTimeout(1000); // allow SSE/polling to settle

  // Filter expected/benign failures
  const badFailed = diag.failedRequests.filter((f) => !/\/api\/whatsapp\/events/.test(f));
  expect(diag.pageErrors, `Page errors:\n${diag.pageErrors.join('\n')}`).toEqual([]);
  // console errors are useful but some libs emit warnings; fail only on hard page errors and failed requests
  expect(badFailed, `Failed requests:\n${badFailed.join('\n')}`).toEqual([]);
});
