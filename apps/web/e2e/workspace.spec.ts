import { chooseOption, openChoices } from './fixtures/record-choice';
import { writeFile } from 'node:fs/promises';
import type { JournalApprovalContext } from '@erp/contracts';
import { test, expect, type Page, type Browser } from '@playwright/test';

const password = 'Local-accounting-demo-only!';
const code = '417825';
const httpsPort = process.env.ERP_BROWSER_HTTPS_PORT;
const webPort = process.env.ERP_DEMO_PORT ?? '3417';
const origin = httpsPort ? 'https://127.0.0.1:' + httpsPort : 'http://127.0.0.1:' + webPort;
const workflow = 'accounting/journal-workflows';
const today = () => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kuala_Lumpur',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const value = (type: string) => parts.find((part) => part.type === type)?.value;
  return [value('year'), value('month'), value('day')].join('-');
};

async function login(browser: Browser, who: string) {
  const context = await browser.newContext({
    baseURL: origin,
    viewport: { width: 1440, height: 960 },
  });
  const page = await context.newPage();
  await page.goto('/sign-in');
  await signIn(page, who);
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  await expect(page.getByText('Local synthetic data')).toBeVisible();
  await expect(page.getByLabel('Legal company')).not.toHaveValue('');
  return { context, page, base: new URL(page.url()).pathname };
}

async function signIn(page: Page, who: string) {
  await page
    .getByLabel('Username or email address', { exact: true })
    .fill(who + '@workspace.example.invalid');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

async function localApi(page: Page, path: string, method = 'GET', body?: object) {
  return page.evaluate(
    async ({ path, method, body }) => {
      const genResponse = await fetch('/api/session');
      const { generation } = (await genResponse.json()) as { generation: string };
      const [, , tenant, company] = location.pathname.split('/');
      const url = new URL('/api/erp/' + path, location.origin);
      url.searchParams.set('tenant', tenant ?? '');
      url.searchParams.set('company', company ?? '');
      const response = await fetch(url, {
        method,
        headers: {
          'x-workspace-session': generation,
          ...(body && { 'content-type': 'application/json', 'x-erp-action': 'same-origin' }),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, data: (await response.json()) as ProbeResponse };
    },
    { path, method, body },
  );
}

async function verify(page: Page) {
  await expect(page.getByRole('dialog', { name: 'Verify your authenticator' })).toBeVisible();
  await page.getByLabel('Verification code').fill(code);
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

async function verifyFixtureSession(page: Page) {
  const result = await page.evaluate(async (verification) => {
    const response = await fetch('/api/session');
    const { generation } = (await response.json()) as { generation: string };
    const headers = {
      'x-workspace-session': generation,
      'x-erp-action': 'same-origin',
      'content-type': 'application/json',
    };
    const factors = await fetch('/api/session', {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'factors' }),
    });
    const value = (await factors.json()) as { factors: { id: string }[] };
    const outcome = await fetch('/api/session', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'verify',
        factorId: value.factors[0]?.id,
        code: verification,
      }),
    });
    return outcome.status;
  }, code);
  expect(result).toBe(200);
}

test('staff section changes restrict navigation and server access until restored', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const admin = await login(browser, 'administrator');
  const staff = await login(browser, 'preparer');
  const { page } = admin;
  try {
    // The isolated fixture enforces assurance on sensitive identity operations.
    await verifyFixtureSession(page);
    await page.goto(admin.base + '/user-access/accessibility');
    const picker = page.locator('.access-page select').first();
    const preparer = picker.locator('option').filter({ hasText: /preparer/i });
    await expect(preparer).toHaveCount(1);
    await picker.selectOption({ label: (await preparer.innerText()).trim() });
    const editor = page.locator('.section-editor');
    await expect(editor).toBeVisible();
    await expect(editor.getByRole('button', { name: 'Restore role permissions' })).toHaveCount(0);
    await editor.locator('select').first().selectOption({ label: 'Custom' });
    await page.getByLabel('Filter permissions').fill('Calendar');
    await page.getByLabel('Calendar · View', { exact: true }).check();
    const restore = page.getByRole('button', { name: 'Restore role permissions' });
    await page.getByRole('button', { name: 'Save permissions' }).click();
    await expect(restore).toBeVisible();
    try {
      await staff.page.goto(staff.base + '/calendar');
      const nav = staff.page.getByRole('navigation', { name: 'Accounting navigation' });
      await expect(nav.getByRole('link', { name: 'Calendar', exact: true })).toBeVisible();
      await expect(nav.getByRole('link', { name: 'Dashboard', exact: true })).toHaveCount(0);
      await expect(nav.locator('.workspace-nav-group')).toHaveCount(0);
      await expect(nav.getByRole('button', { name: 'Create', exact: true })).toHaveCount(0);
      await expect(staff.page.getByRole('button', { name: 'New entry' })).toHaveCount(0);
      expect((await localApi(staff.page, 'accounting/ledger/trial-balance')).status).toBe(403);
      await staff.page.goto(staff.base + '/trial-balance');
      await expect(staff.page.getByRole('heading', { name: 'My workspace' })).toBeVisible();
    } finally {
      page.once('dialog', (dialog) => void dialog.accept());
      await restore.click();
      await expect(restore).toHaveCount(0);
    }
    await staff.page.goto(staff.base);
    await expect(staff.page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  } finally {
    await admin.context.close();
    await staff.context.close();
  }
});

async function sidebarLink(page: Page, group: string, name: string) {
  const navigation = page.getByRole('navigation', { name: 'Accounting navigation' });
  const link = navigation.getByRole('link', { name, exact: true });
  if (!(await link.isVisible()))
    await navigation.locator('summary').getByText(group, { exact: true }).click();
  await link.click();
}

async function editor(page: Page, title: string, amount = '900719925474099.12', currency = 'MYR') {
  await sidebarLink(page, 'Accounting', 'Journal Voucher');
  await page.getByRole('link', { name: 'New journal', exact: true }).click();
  await page.getByLabel('Business date').fill(today());
  await page.getByLabel('Accounting date', { exact: true }).fill(today());
  await page.getByLabel('Description', { exact: true }).fill(title);
  await page.getByLabel('Description', { exact: true }).press('Tab');
  await expect(page.getByLabel('Backdate reason')).toBeFocused();
  await chooseOption(
    page.getByLabel('Line 1 account', { exact: true }),
    { label: '7100 · Travel office expense' },
    '7100',
  );
  await chooseOption(
    page.getByLabel('Line 2 account', { exact: true }),
    { label: '1100 · Operating bank' },
    '1100',
  );
  for (const i of [1, 2]) {
    await page.getByLabel('Line ' + String(i) + ' amount', { exact: true }).fill(amount);
    if (currency !== 'MYR')
      await page
        .getByLabel('Line ' + String(i) + ' currency', { exact: true })
        .selectOption(currency);
  }
}

async function approve(checker: Page, nominated = 'preparer') {
  await checker.getByRole('button', { name: 'Generate review' }).click();
  await expect(checker.getByRole('table', { name: 'Resolved accounting effects' })).toBeVisible();
  await checker.getByLabel('Nominated executor').selectOption(nominated);
  if (await checker.getByRole('button', { name: 'Verify to approve' }).count()) {
    await checker.getByRole('button', { name: 'Verify to approve' }).click();
    await verify(checker);
    await expect(checker.getByText('Awaiting approval', { exact: true }).first()).toBeVisible();
  }
  await checker.getByRole('button', { name: 'Approve journal', exact: true }).click();
  await expect(checker.getByText('approved', { exact: true }).first()).toBeVisible();
}

test('prepares, independently approves, reconciles a lost posting response and reads the ledger', async ({
  browser,
}, testInfo) => {
  const maker = await login(browser, 'preparer');
  const checker = await login(browser, 'checker');
  const other = await login(browser, 'executor');
  await expect(
    maker.page.getByRole('button', { name: 'Before Payables', exact: true }),
  ).toBeVisible();
  const contrast = await maker.page.evaluate(() => {
    const luminance = (color: string) => {
      const parts = color.match(/[\d.]+/g) ?? [];
      return [0.2126, 0.7152, 0.0722].reduce((total, weight, index) => {
        const channel = Number(parts[index] ?? 0) / 255;
        return (
          total +
          weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
        );
      }, 0);
    };
    return [
      '.env-pill',
      '.sidebar nav a[aria-current="page"]',
      '.ticket-switch button[aria-pressed="true"]',
    ].map((selector) => {
      const element = document.querySelector(selector);
      if (!element) return 0;
      const style = getComputedStyle(element);
      const text = luminance(style.color);
      const surface = luminance(style.backgroundColor);
      return (Math.max(text, surface) + 0.05) / (Math.min(text, surface) + 0.05);
    });
  });
  expect(Math.min(...contrast)).toBeGreaterThanOrEqual(4.5);
  await maker.page.screenshot({
    path: testInfo.outputPath('workspace-desktop.png'),
    fullPage: true,
  });
  await sidebarLink(maker.page, 'Settings', 'Accounting Setup');
  await expect(
    maker.page.getByRole('heading', { name: 'Accounting Setup', exact: true }),
  ).toBeVisible();
  await maker.page.screenshot({
    path: testInfo.outputPath('accounting-readiness.png'),
    fullPage: true,
  });
  await maker.page.getByRole('link', { name: 'Dashboard', exact: true }).click();
  const title = 'Synthetic office reimbursement';
  await editor(maker.page, title);
  await maker.page.screenshot({ path: testInfo.outputPath('journal-editor.png'), fullPage: true });
  await maker.page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => maker.page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
  await expect(
    maker.page.getByRole('button', { name: 'Save draft', exact: true }).first(),
  ).toBeInViewport();
  await expect
    .poll(() =>
      maker.page.locator('.journal-entry-totals').evaluate((totals) =>
        [...totals.querySelectorAll('.amount, small')].every((element) => {
          const bounds = element.getBoundingClientRect();
          return (
            bounds.right <= document.documentElement.clientWidth &&
            element.scrollWidth <= element.clientWidth + 1
          );
        }),
      ),
    )
    .toBe(true);
  await maker.page.screenshot({
    path: testInfo.outputPath('journal-editor-narrow.png'),
    fullPage: true,
  });
  await maker.page.setViewportSize({ width: 1440, height: 960 });
  const initialContext = maker.page.waitForResponse((response) =>
    response.url().includes('/approval-context'),
  );
  await maker.page.getByRole('button', { name: 'Save draft', exact: true }).first().click();
  const contextResponse = await initialContext;
  expect(contextResponse.status(), contextResponse.ok() ? '' : await contextResponse.text()).toBe(
    200,
  );
  await expect(maker.page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await maker.page.getByRole('button', { name: 'Submit journal' }).click();
  await expect(maker.page.getByText('Awaiting approval', { exact: true })).toBeVisible();
  const id = new URL(maker.page.url()).pathname.split('/').at(-1) ?? '';
  await expect(
    maker.page.getByRole('button', { name: 'Approve journal', exact: true }),
  ).toHaveCount(0);
  await expect(maker.page.getByText('Independent approval required')).toBeVisible();
  expect(checker.base).toBe(maker.base);
  const [queue] = await Promise.all([
    checker.page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === '/api/erp/' + workflow && url.searchParams.get('status') === 'submitted'
      );
    }),
    checker.page.goto(checker.base + '/approvals'),
  ]);
  expect(queue.status()).toBe(200);
  const submitted = (await queue.json()) as {
    items: { id: string; description: string | null; status: string }[];
  };
  expect(submitted.items).toContainEqual(
    expect.objectContaining({ id, description: title, status: 'submitted' }),
  );
  const approvalsTable = checker.page.getByRole('table', { name: 'Approvals', exact: true });
  await expect(approvalsTable.getByRole('link', { name: title, exact: true })).toHaveAttribute(
    'href',
    checker.base + '/journals/' + id,
  );
  await approvalsTable.getByRole('link', { name: title, exact: true }).click();
  await checker.page.getByRole('button', { name: 'Generate review' }).click();
  await expect(
    checker.page.getByRole('table', { name: 'Resolved accounting effects' }),
  ).toBeVisible();
  await checker.page.getByLabel('Nominated executor').selectOption('preparer');
  await checker.page.screenshot({
    path: testInfo.outputPath('independent-review.png'),
    fullPage: true,
  });
  let approvals = 0;
  checker.page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/approve'))
      approvals++;
  });
  await checker.page.getByRole('button', { name: 'Verify to approve' }).click();
  await verify(checker.page);
  await expect(checker.page.getByText('Awaiting approval', { exact: true }).first()).toBeVisible();
  expect(approvals).toBe(0);
  await checker.page.getByRole('button', { name: 'Approve journal', exact: true }).click();
  await expect(checker.page.getByText('approved', { exact: true }).first()).toBeVisible();
  await other.page.goto(other.base + '/journals/' + id);
  await expect(
    other.page.getByText('This record is unavailable in the selected company.'),
  ).toBeVisible();
  await verifyFixtureSession(other.page);
  const wrong = await localApi(other.page, workflow + '/' + id + '/post', 'POST', {
    operationId: crypto.randomUUID(),
    expectedVersion: 3,
  });
  expect(wrong.status).toBe(404);
  expect(wrong.data.code).toBe('JOURNAL_WORKFLOW_NOT_FOUND');
  await maker.page.getByRole('button', { name: 'Refresh', exact: true }).click();
  const approvalRead = await localApi(maker.page, workflow + '/' + id + '/approval-context');
  expect(approvalRead.status).toBe(200);
  const authority = approvalRead.data as unknown as JournalApprovalContext;
  expect(authority.approver?.name).toBe('Demo checker');
  expect(authority.preparer.name).toBe('Demo preparer');
  expect(authority.approver?.id).not.toBe(authority.preparer.id);
  expect(authority.executor?.id).toBe(authority.preparer.id);
  let attempted = 0;
  maker.page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/post'))
      attempted++;
  });
  await maker.page.getByRole('button', { name: 'Verify to post' }).click();
  await verify(maker.page);
  await expect(maker.page.getByText('approved', { exact: true }).first()).toBeVisible();
  expect(attempted).toBe(0);
  let sent = 0;
  interface PostedReceipt {
    journalId: string;
    journalNumber: string;
  }
  let committed: PostedReceipt | undefined;
  let operationId: string | undefined;
  await maker.page.route('**/api/erp/accounting/journal-workflows/*/post?*', async (route) => {
    sent++;
    operationId = (route.request().postDataJSON() as { operationId: string }).operationId;
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    committed = ((await response.json()) as { receipt: PostedReceipt }).receipt;
    await route.abort('failed');
  });
  const lost = maker.page.waitForEvent('requestfailed', {
    predicate: (request) => new URL(request.url()).pathname.endsWith('/post'),
  });
  await maker.page.getByRole('button', { name: 'Post journal', exact: true }).dblclick();
  await lost;
  await expect(maker.page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await expect(
    maker.page.getByText('Posting status is not yet confirmed', { exact: true }),
  ).toBeVisible();
  expect(sent).toBe(1);
  if (!committed || !operationId) throw new Error('Missing committed posting evidence');
  await expect(
    maker.page.getByRole('button', { name: 'Reconcile posting', exact: true }),
  ).toBeEnabled();
  await maker.page.screenshot({
    path: testInfo.outputPath('unresolved-posting.png'),
    fullPage: true,
  });
  const workflowUrl = origin + new URL(maker.page.url()).pathname;
  const stored = () =>
    maker.page.evaluate(
      (id) =>
        Object.keys(sessionStorage)
          .filter((key) => key.startsWith('erp-unresolved:') && key.endsWith(':' + id))
          .map((key) => sessionStorage.getItem(key)),
      id,
    );
  expect(await stored()).toEqual([operationId]);
  await maker.page.reload();
  await expect(maker.page.getByText('Posting was recorded', { exact: true })).toBeVisible();
  expect(await stored()).toEqual([operationId]);
  const restartStatus = await controlStatus('restart-web');
  expect(restartStatus).toBe(204);
  let retiredSessionStatus: number | undefined;
  await expect
    .poll(async () => {
      retiredSessionStatus = (
        await maker.context.request.get('/api/session').catch(() => null)
      )?.status();
      return retiredSessionStatus;
    })
    .toBe(401);
  await maker.page.goto(workflowUrl);
  await expect(maker.page).toHaveURL(/sign-in/);
  await signIn(maker.page, 'preparer');
  await expect(maker.page).toHaveURL(workflowUrl);
  await expect(maker.page.getByText('Posting was recorded', { exact: true })).toBeVisible();
  expect(await stored()).toEqual([operationId]);
  await maker.page.getByRole('button', { name: 'Verify to reconcile', exact: true }).click();
  await verify(maker.page);
  const reconciled = maker.page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/reconcile'),
  );
  await maker.page.getByRole('button', { name: 'Reconcile posting', exact: true }).click();
  const reconciliation = await reconciled;
  const recovered = (await reconciliation.json()) as { receipt: PostedReceipt; outcome: string };
  const reconciledOperation = (reconciliation.request().postDataJSON() as { operationId: string })
    .operationId;
  // Each workflow audit command has its own request identity. The ledger key belongs to the approved source.
  expect(reconciledOperation).not.toBe(operationId);
  expect(recovered.outcome).toBe('committed');
  expect(recovered.receipt).toMatchObject({
    journalId: committed.journalId,
    journalNumber: committed.journalNumber,
  });
  expect(sent).toBe(1);
  expect(attempted).toBe(1);
  await expect.poll(stored).toEqual([]);
  await expect(
    maker.page.getByRole('status').filter({ hasText: 'Posted as DEMO-J' }),
  ).toBeVisible();
  await expect(maker.page.getByRole('link', { name: 'Open posted journal' })).toBeVisible();
  await maker.page.getByRole('link', { name: 'Open posted journal' }).click();
  await expect(maker.page.getByRole('heading', { name: /DEMO-J/ })).toBeVisible();
  await expect(
    maker.page
      .getByRole('table', { name: 'Posted journal lines' })
      .getByText('900,719,925,474,099.1200', { exact: true }),
  ).toHaveCount(2);
  const postedLines = maker.page.getByRole('table', { name: 'Posted journal lines' });
  const columnPicker = maker.page
    .locator('.data-grid')
    .filter({ has: postedLines })
    .locator('details');
  await columnPicker.locator('summary').click();
  await columnPicker
    .getByRole('checkbox', { name: 'Show Description column', exact: true })
    .uncheck();
  await expect(
    postedLines.getByRole('columnheader', { name: 'Description', exact: true }),
  ).toHaveCount(0);
  await maker.page.emulateMedia({ media: 'print' });
  await expect(
    postedLines.getByRole('columnheader', { name: 'Description', exact: true }),
  ).toBeVisible();
  await maker.page.emulateMedia({ media: 'screen' });
  await columnPicker.getByRole('button', { name: 'Show all' }).click();
  await expect(
    postedLines.getByRole('columnheader', { name: 'Description', exact: true }),
  ).toBeVisible();
  await columnPicker.locator('summary').click();
  await maker.page.screenshot({ path: testInfo.outputPath('posted-journal.png'), fullPage: true });
  await sidebarLink(maker.page, 'Accounting', 'General Ledger');
  await chooseOption(maker.page.getByLabel('Account', { exact: true }), {
    label: '7100 · Travel office expense',
  });
  await maker.page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(maker.page.getByRole('table', { name: 'General Ledger movements' })).toBeVisible();
  await maker.page.screenshot({ path: testInfo.outputPath('general-ledger.png'), fullPage: true });
  await sidebarLink(maker.page, 'Accounting', 'Trial Balance');
  await expect(maker.page.getByRole('table', { name: 'Trial balance movements' })).toBeVisible();
  await expect(
    maker.page.getByLabel('Company totals').getByText('900,719,925,474,099.1200', { exact: true }),
  ).toHaveCount(4);
  await maker.page.setViewportSize({ width: 1366, height: 768 });
  await maker.page.screenshot({
    path: testInfo.outputPath('trial-balance-laptop.png'),
    fullPage: true,
  });
  await maker.page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => maker.page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
  await expect
    .poll(() =>
      maker.page.evaluate(() =>
        Array.from(document.querySelectorAll('.report-summary .amount')).every(
          (cell) => cell.scrollWidth <= cell.clientWidth,
        ),
      ),
    )
    .toBe(true);
  await maker.page.screenshot({
    path: testInfo.outputPath('workspace-narrow.png'),
    fullPage: true,
  });
  const evidenceResponse = await fetch(
    'http://127.0.0.1:' + String(Number(webPort) + 1) + '/journal-witness/' + id,
    {
      method: 'POST',
      headers: { 'x-local-fixture-key': process.env.ERP_BROWSER_CONTROL_KEY ?? '' },
    },
  );
  expect(evidenceResponse.status).toBe(200);
  const evidence = (await evidenceResponse.json()) as {
    action: string;
    operationId: string;
    actorId: string;
    journalId: string;
    journalNumber: string;
    ledgerKey: string;
    authorizationId: string;
  }[];
  expect(evidence).toHaveLength(2);
  const header = {
    journalId: committed.journalId,
    journalNumber: committed.journalNumber,
    actorId: authority.executor?.id,
    ledgerKey: 'manual:' + id,
  };
  expect(evidence[0]).toMatchObject({
    ...header,
    action: 'reconcile',
    operationId: reconciledOperation,
  });
  expect(evidence[1]).toMatchObject({ ...header, action: 'start_post', operationId });
  expect(evidence[0]?.authorizationId).toMatch(/^[0-9a-f-]{36}$/);
  expect(evidence[1]?.authorizationId).toBe(evidence[0]?.authorizationId);
  await writeFile(
    testInfo.outputPath('journal-restart-reconciliation.json'),
    JSON.stringify(
      {
        source: id,
        company: maker.base.split('/').at(-1),
        queueStatus: queue.status(),
        operationId,
        reconciledOperation,
        result: recovered.outcome,
        database: evidence,
        committedJournal: committed.journalId,
        committedNumber: committed.journalNumber,
        reconciledJournal: recovered.receipt.journalId,
        reconciledNumber: recovered.receipt.journalNumber,
        preparer: authority.preparer.id,
        approver: authority.approver?.id,
        executor: authority.executor?.id,
        outsideExecutorStatus: wrong.status,
        restartStatus,
        retiredSessionStatus,
        postRequests: attempted,
        upstreamPosts: sent,
        reconcileStatus: reconciliation.status(),
        operationSurvivedReauthentication: true,
        pendingClearedAfterReconciliation: true,
      },
      null,
      2,
    ),
  );
  await maker.context.close();
  await checker.context.close();
  await other.context.close();
});

test('preserves entered content on optimistic conflict and rechecks stale reviews', async ({
  browser,
}, testInfo) => {
  const maker = await login(browser, 'preparer');
  const title = 'Conflicting journal revision';
  await editor(maker.page, title, '100.25', 'USD');
  await maker.page.getByRole('button', { name: 'Save draft', exact: true }).first().click();
  await expect(maker.page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  const id = new URL(maker.page.url()).pathname.split('/').at(-1) ?? '';
  const other = await maker.context.newPage();
  await other.goto(maker.base + '/journals/' + id);
  await other.getByLabel('Description', { exact: true }).fill('Second tab saved title');
  await other.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(other.getByText('Draft saved', { exact: true })).toBeVisible();
  await maker.page
    .getByLabel('Description', { exact: true })
    .fill('Entries retained after conflict');
  await maker.page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(maker.page.getByText('A newer revision is available')).toBeVisible();
  await expect(maker.page.getByLabel('Description', { exact: true })).toHaveValue(
    'Entries retained after conflict',
  );
  const formerCompany = maker.base;
  const chosen = await other
    .getByLabel('Legal company')
    .locator('option')
    .evaluateAll(
      (options, current) =>
        options
          .find(
            (option) =>
              option instanceof HTMLOptionElement && option.value && option.value !== current,
          )
          ?.getAttribute('value'),
      formerCompany,
    );
  if (!chosen) throw new Error('Second company route is missing');
  await other.getByLabel('Legal company').selectOption(chosen);
  await expect(other).toHaveURL(origin + chosen);
  await expect(maker.page.getByLabel('Description', { exact: true })).toHaveValue(
    'Entries retained after conflict',
  );
  await expect(maker.page).toHaveURL((url) => url.pathname === formerCompany + '/journals/' + id);
  await other.goto(formerCompany + '/journals/' + id);
  const leavePrompt = maker.page.waitForEvent('dialog');
  const leaveClick = maker.page.getByRole('link', { name: 'Dashboard', exact: true }).click();
  const leave = await leavePrompt;
  expect(leave.type()).toBe('confirm');
  expect(leave.message()).toContain('unsaved changes');
  await leave.dismiss();
  await leaveClick;
  await expect(maker.page.getByLabel('Description', { exact: true })).toHaveValue(
    'Entries retained after conflict',
  );
  await other.getByRole('button', { name: 'Submit journal' }).click();
  await expect(other.getByText('Awaiting approval', { exact: true })).toBeVisible();
  const checker = await login(browser, 'checker');
  await checker.page.goto(checker.base + '/journals/' + id);
  await checker.page.getByRole('button', { name: 'Generate review' }).click();
  await expect(
    checker.page.getByRole('table', { name: 'Resolved accounting effects' }),
  ).toBeVisible();
  await expect(
    checker.page
      .getByRole('table', { name: 'Resolved accounting effects' })
      .getByRole('cell')
      .filter({ hasText: /4\.4250000000/ }),
  ).toHaveCount(2);
  await checker.page.getByLabel('Nominated executor').selectOption('approver');
  await checker.page.screenshot({
    path: testInfo.outputPath('independent-review-fx.png'),
    fullPage: true,
  });
  await checker.page.getByRole('button', { name: 'Verify to approve' }).click();
  await verify(checker.page);
  let allowApproval: () => void = () => undefined;
  const heldApproval = new Promise<void>((resolve) => {
    allowApproval = resolve;
  });
  await checker.page.route(
    '**/api/erp/accounting/journal-workflows/*/approve?*',
    async (route) => {
      await heldApproval;
      await route.continue();
    },
    { times: 1 },
  );
  const started = checker.page.waitForRequest((request) =>
    new URL(request.url()).pathname.endsWith('/approve'),
  );
  const click = checker.page.getByRole('button', { name: 'Approve journal', exact: true }).click();
  await started;
  await other.getByRole('button', { name: 'Withdraw', exact: true }).click();
  await other
    .getByLabel('Reason', { exact: true })
    .fill('Independent fixture asks to re-review these effects');
  await other.getByRole('button', { name: 'Confirm withdraw' }).click();
  await expect(other.getByText('Awaiting approval', { exact: true })).toHaveCount(0);
  const deniedApproval = checker.page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith('/journal-workflows/' + id + '/approve') &&
      response.request().method() === 'POST',
  );
  const deniedDetail = checker.page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith('/journal-workflows/' + id) &&
      response.request().method() === 'GET',
  );
  allowApproval();
  await click;
  for (const response of await Promise.all([deniedApproval, deniedDetail])) {
    expect(response.status()).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'JOURNAL_WORKFLOW_NOT_FOUND' });
  }
  await expect(checker.page.getByRole('main').getByRole('alert')).toContainText(
    'This record is unavailable in the selected company.',
  );
  await expect(
    checker.page.getByRole('table', { name: 'Resolved accounting effects' }),
  ).toHaveCount(0);
  await expect(checker.page.getByRole('button', { name: 'Approve journal' })).toHaveCount(0);
  await other.getByRole('button', { name: 'Submit journal' }).click();
  await expect(other.getByText('Awaiting approval', { exact: true })).toBeVisible();
  await checker.page.reload();
  await approve(checker.page, 'approver');
  await maker.context.close();
  await checker.context.close();
});

test('protects private routes, checks origin and clears the former company and session', async ({
  browser,
  request,
}) => {
  const publicRead = await request.get('/api/erp/me');
  expect(publicRead.status()).toBe(401);
  expect(publicRead.headers()['cache-control']).toContain('no-store');
  const badOrigin = await request.post('/api/session', {
    headers: { origin: 'http://example.invalid', 'x-erp-action': 'same-origin' },
    data: { action: 'signin', email: 'x@example.invalid', password: 'x' },
  });
  expect(badOrigin.status()).toBe(403);
  const guest = await browser.newPage({ baseURL: origin });
  await guest.goto('/workspace');
  await expect(guest).toHaveURL(/sign-in/);
  await guest.goto('/sign-in?returnTo=https%3A%2F%2Fexample.invalid');
  await guest
    .getByLabel('Username or email address', { exact: true })
    .fill('preparer@workspace.example.invalid');
  await guest.getByLabel('Password').fill(password);
  await guest.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(guest).toHaveURL(
    (url) => url.origin === origin && url.pathname.startsWith('/workspace'),
  );
  const maker = await login(browser, 'preparer');
  const cookies = await maker.context.cookies();
  expect(
    cookies.some(
      (cookie) =>
        cookie.name === (httpsPort ? '__Host-erp-workspace' : 'erp-loopback-workspace') &&
        cookie.httpOnly &&
        cookie.secure === Boolean(httpsPort) &&
        cookie.path === '/' &&
        cookie.domain === '127.0.0.1' &&
        cookie.sameSite === 'Strict',
    ),
  ).toBe(true);
  const rejected = await request.post('/api/session', {
    headers: { origin, 'x-forwarded-host': '127.0.0.1', 'x-forwarded-proto': 'https' },
    data: { action: 'signin', email: 'x@example.invalid', password: 'x' },
  });
  expect(rejected.status()).toBe(403);
  const forwarded = await request.post('/api/session', {
    headers: {
      origin: 'https://foreign.example.invalid',
      'x-erp-action': 'same-origin',
      'x-forwarded-host': 'foreign.example.invalid',
      'x-forwarded-proto': 'https',
    },
    data: { action: 'signin', email: 'x@example.invalid', password: 'x' },
  });
  expect(forwarded.status()).toBe(403);
  const forbidden = await localApi(maker.page, 'users');
  expect(forbidden.status).toBe(403);
  expect((await localApi(maker.page, 'unavailable-workflow')).status).toBe(404);
  const other = await maker.context.newPage();
  await other.goto(maker.base + '/posted');
  await expect(
    other.getByRole('heading', { name: 'Posted journals', exact: true, level: 1 }),
  ).toBeVisible();
  let ready: () => void = () => undefined;
  let resume: () => void = () => undefined;
  const oldReport = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const releaseReport = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await maker.page.route(
    '**/api/erp/accounting/ledger/journals?*',
    async (route) => {
      const result = await route.fetch();
      expect(result.status()).toBe(200);
      ready();
      await releaseReport;
      await route.fulfill({ response: result }).catch(() => undefined);
    },
    { times: 1 },
  );
  await maker.page.goto(maker.base + '/posted');
  await oldReport;
  const choices = maker.page.getByLabel('Legal company').locator('option');
  const second = await choices.nth(2).getAttribute('value');
  expect(second).toBeTruthy();
  if (!second) throw new Error('Second company is missing');
  const target = second === maker.base ? await choices.nth(1).getAttribute('value') : second;
  if (!target) throw new Error('Second company route is missing');
  await maker.page.getByLabel('Legal company').selectOption(target);
  await expect(maker.page).toHaveURL(new RegExp(target + '$'));
  resume();
  await expect(
    maker.page.getByText('Reporting configuration incomplete', { exact: true }),
  ).toBeVisible();
  await sidebarLink(maker.page, 'Accounting', 'Posted journals');
  await expect(maker.page.getByText('No records for the selected dates.')).toBeVisible();
  await maker.page.route('**/api/erp/accounting/ledger/journals?*', (route) =>
    route.fulfill({ status: 503, json: { status: 503, code: 'ERP_UNAVAILABLE' } }),
  );
  await maker.page.reload();
  await expect(maker.page.getByText('Service unavailable', { exact: true })).toBeVisible();
  await expect(maker.page.getByText('No records for the selected dates.')).toHaveCount(0);
  await maker.page.getByRole('button', { name: 'Sign out' }).click();
  await expect(maker.page).toHaveURL(/sign-in/);
  await other.bringToFront();
  await expect(other).toHaveURL(/sign-in/);
  await maker.context.close();
  await guest.close();
});

test('serialises concurrent reads across a provider token rotation', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: origin });
  const page = await context.newPage();
  await page.goto('/sign-in');
  const states = await page.evaluate(async (fixturePassword) => {
    const start = await fetch('/api/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-erp-action': 'same-origin' },
      body: JSON.stringify({
        action: 'signin',
        email: 'reader@workspace.example.invalid',
        password: fixturePassword,
      }),
    });
    const created = (await start.json()) as { generation: string };
    const checks = await Promise.all(
      [1, 2, 3, 4].map(async () => {
        const response = await fetch('/api/session');
        const session = (await response.json()) as { generation: string };
        return { status: response.status, same: session.generation === created.generation };
      }),
    );
    return { start: start.status, checks };
  }, password);
  expect(states).toEqual({
    start: 200,
    checks: Array.from({ length: 4 }, () => ({ status: 200, same: true })),
  });
  await context.close();
});

test('requires sign-in when the provider session has expired', async ({ page }) => {
  test.skip(process.env.ERP_TEST_RELIABILITY !== '1', 'Requires the owned identity fixture');
  await page.goto('/sign-in');
  const start = await page.request.post('/api/session', {
    headers: { origin, 'x-erp-action': 'same-origin' },
    data: { action: 'signin', email: 'reader@workspace.example.invalid', password },
  });
  expect(start.status()).toBe(200);
  const expire = await fetch(
    'http://127.0.0.1:' + String(Number(webPort) + 1) + '/reliability/expire-reader',
    {
      method: 'POST',
      headers: { 'x-local-fixture-key': process.env.ERP_BROWSER_CONTROL_KEY ?? '' },
    },
  );
  expect(expire.status).toBe(204);
  const expired = await page.request.get('/api/session');
  expect(expired.status()).toBe(401);
  expect(await expired.json()).toMatchObject({ code: 'SESSION_EXPIRED' });
  await signIn(page, 'preparer');
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
});

test('retires the opaque session during delayed refresh and MFA rotation', async ({
  browser,
  request,
}) => {
  for (const kind of ['refresh', 'verify'] as const) {
    const context = await browser.newContext({ baseURL: origin });
    const headers = { origin, 'x-erp-action': 'same-origin' };
    const post = (data: object, generation?: string) =>
      context.request.post('/api/session', {
        headers: { ...headers, ...(generation && { 'x-workspace-session': generation }) },
        data,
      });
    try {
      const signedIn = await post({
        action: 'signin',
        email: (kind === 'refresh' ? 'reader' : 'checker') + '@workspace.example.invalid',
        password,
      });
      expect(signedIn.status()).toBe(200);
      expect(signedIn.headers()['cache-control']).toContain('no-store');
      const { generation } = (await signedIn.json()) as { generation: string };
      const setCookie = signedIn.headers()['set-cookie'] ?? '';
      expect(setCookie).toContain('HttpOnly');
      if (httpsPort) {
        expect(setCookie).toMatch(/^__Host-erp-workspace=.*; Secure(?:;|$)/);
        expect(setCookie).not.toMatch(/; Domain=/i);
      }
      const old = (await context.cookies())[0];
      if (!old) throw new Error('Workspace cookie missing');
      const resent = { cookie: old.name + '=' + old.value };
      let factorId;
      if (kind === 'verify') {
        const factors = await post({ action: 'factors' }, generation);
        factorId = ((await factors.json()) as { factors: { id: string }[] }).factors[0]?.id;
        expect(factorId).toBeTruthy();
      }
      await control('auth-hold/' + kind);
      const inFlight =
        kind === 'refresh'
          ? context.request.get('/api/session')
          : post({ action: 'verify', factorId, code }, generation);
      await expect.poll(() => controlStatus('auth-pending')).toBe(204);
      const logout = post({ action: 'logout' }, generation);
      await expect
        .poll(
          async () => {
            const reply = await request
              .get('/api/session', { headers: resent, timeout: 850 })
              .catch(() => null);
            return reply?.status();
          },
          { timeout: 4000 },
        )
        .toBe(401);
      await control('auth-release');
      const retired = await inFlight;
      expect(retired.status()).toBe(401);
      expect(retired.headers()['set-cookie']).toBeUndefined();
      expect(retired.headers()['cache-control']).toContain('no-store');
      const signedOut = await logout;
      expect(signedOut.status()).toBe(200);
      expect(signedOut.headers()['set-cookie']).toContain('Max-Age=0');
      expect((await request.get('/api/session', { headers: resent })).status()).toBe(401);
    } finally {
      await control('auth-release');
      await context.close();
    }
  }
});

interface DemoWorkflow {
  id: string;
  version: number;
  revision: number;
}
interface DemoReview {
  id: string;
  digest: string;
  issues: string[];
}
interface ProbeResponse {
  id?: string;
  items?: { id: string; code: string; classification: string }[];
  workflow?: DemoWorkflow;
  review?: DemoReview;
  code?: string;
}

test('records cheque receipts, deposits and payments in the selected company', async ({
  browser,
}) => {
  const { context, page, base } = await login(browser, 'preparer');
  const reference = 'CHQ-' + String(Date.now());
  const endpoint = 'finance/cheques';
  const save = page.getByRole('button', { name: 'Save', exact: true });
  const viewList = page.getByRole('button', { name: 'Data List', exact: true });
  await sidebarLink(page, 'Banking', 'Cheque Receive');
  await page.getByLabel('Cheque no.', { exact: true }).fill(reference);
  await page.getByLabel('Bank name', { exact: true }).fill('Fixture Cheque Bank');
  await chooseOption(page.getByLabel('Receive from / credit'), {
    label: '1211 · B2B agent control',
  });
  await page.getByLabel('Receive amount (MYR)').fill('250.045');
  await page.getByRole('checkbox', { name: 'Cash cheque' }).check();
  await save.click();
  await expect(
    page.getByText('Enter amounts using the company currency’s precision.'),
  ).toBeVisible();
  await page.getByLabel('Receive amount (MYR)').fill('250.04');
  const postedReceipt = page.waitForRequest(
    (request) => request.url().includes('/' + endpoint + '?') && request.method() === 'POST',
  );
  await save.click();
  const receivedInput: unknown = (await postedReceipt).postDataJSON();
  expect(receivedInput).toEqual(
    expect.objectContaining({ chequeNumber: reference, kind: 'receive' }),
  );
  await expect(page.getByText('Cheque Receive saved')).toBeVisible();
  const receivedId = await page.getByLabel('Entry no.').inputValue();
  await viewList.click();
  await expect(page.getByRole('row').filter({ hasText: reference })).toContainText(
    'Awaiting deposit',
  );

  await sidebarLink(page, 'Banking', 'Cheque Deposit');
  const source = page.getByRole('combobox', { name: 'Cheque no.', exact: true });
  await chooseOption(source, receivedId);
  await expect(page.getByLabel('Bank name')).toHaveValue('Fixture Cheque Bank');
  await expect(page.getByLabel('Receive amount (MYR)')).toHaveValue('250.0400');
  await chooseOption(page.getByLabel('Deposit to / debit'), {
    label: '1111 · Ticket settlement bank',
  });
  const depositedRequest = page.waitForRequest(
    (request) => request.url().includes('/' + endpoint + '?') && request.method() === 'POST',
  );
  await save.click();
  const depositInput = (await depositedRequest).postDataJSON() as Record<string, string>;
  await expect(page.getByText('Cheque Deposit saved')).toBeVisible();
  const depositedId = await page.getByLabel('Entry no.', { exact: true }).inputValue();
  const replay = await localApi(page, endpoint, 'POST', depositInput);
  expect(replay.status).toBe(201);
  expect(replay.data.id).toBe(depositedId);
  const duplicate = await localApi(page, endpoint, 'POST', {
    ...depositInput,
    operationId: crypto.randomUUID(),
  });
  expect(duplicate).toMatchObject({ status: 409, data: { code: 'CHEQUE_ALREADY_DEPOSITED' } });
  await viewList.click();
  await expect(page.getByRole('row').filter({ hasText: reference })).toContainText('250.0400 MYR');
  await page.getByRole('button', { name: 'View cheque ' + reference }).click();
  await expect(page.getByLabel('Received entry no.')).toHaveValue(receivedId);
  await page.getByRole('button', { name: 'New Info' }).click();
  const undeclared = await openChoices(source);
  await expect(undeclared.getByRole('option', { name: reference })).toHaveCount(0);
  await source.press('Escape');
  await sidebarLink(page, 'Banking', 'Cheque Receive');
  await viewList.click();
  await expect(page.getByRole('row').filter({ hasText: reference })).toContainText('Deposited');

  await sidebarLink(page, 'Banking', 'Cheque Payment');
  await page.getByLabel('Voucher no.').fill('Voucher ' + reference);
  await page.getByLabel('Cheque no.', { exact: true }).fill(reference + '-OUT');
  await chooseOption(page.getByLabel('Payment from / credit'), {
    label: '1111 · Ticket settlement bank',
  });
  await chooseOption(page.getByLabel('Payment to / debit'), {
    label: '7100 · Travel office expense',
  });
  await page.getByLabel('Amount (MYR)', { exact: true }).fill('90.32');
  await save.click();
  await expect(page.getByText('Cheque Payment saved')).toBeVisible();
  await viewList.click();
  await page.getByLabel('Cheque, bank or reference').fill('Voucher ' + reference);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: reference })).toContainText('90.3200 MYR');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  const otherCompany = await page
    .getByLabel('Legal company')
    .locator('option')
    .evaluateAll(
      (options, base) =>
        options
          .map((option) => (option as HTMLOptionElement).value)
          .find((value) => value && value !== base),
      base,
    );
  expect(otherCompany).toBeTruthy();
  if (!otherCompany) throw new Error('Missing second company route');
  await page.goto(otherCompany + '/cheque-receive');
  const other = await localApi(page, endpoint + '/search', 'POST', {
    kind: 'receive',
    search: reference,
  });
  expect(other).toMatchObject({ status: 200, data: { items: [] } });
  const foreign = await localApi(page, endpoint, 'POST', {
    ...depositInput,
    operationId: crypto.randomUUID(),
  });
  expect(foreign.status).toBe(422);
  const reader = await login(browser, 'reader');
  const denied = await localApi(reader.page, endpoint, 'POST', depositInput);
  expect(denied.status).toBe(403);
  await reader.context.close();
  await context.close();
});

async function prepareReview(
  maker: Page,
  checker: Page,
  title: string,
  date: string,
  amount: string,
) {
  const accounts = await localApi(maker, 'accounting/accounts?limit=100');
  expect(accounts.status).toBe(200);
  const values = (accounts.data.items ?? []).filter((item) => ['7100', '1100'].includes(item.code));
  expect(values).toHaveLength(2);
  const created = await localApi(maker, workflow, 'POST', {
    operationId: crypto.randomUUID(),
    draft: {
      accountingDate: date,
      businessDate: date,
      description: title,
      backdateReason: 'Controlled local accounting date for report verification',
      lines: values.map((item) => ({
        accountId: item.id,
        classification: item.classification,
        direction: item.code === '7100' ? 'debit' : 'credit',
        currency: 'MYR',
        amount,
      })),
    },
  });
  expect(created.status).toBe(201);
  if (!created.data.workflow) throw new Error('Created workflow missing');
  const path = workflow + '/' + created.data.workflow.id;
  const action = (page: Page, name: string, version: number, body: object = {}) =>
    localApi(page, path + '/' + name, 'POST', {
      operationId: crypto.randomUUID(),
      expectedVersion: version,
      ...body,
    });
  const submission = await action(maker, 'submit', created.data.workflow.version);
  expect(submission.status).toBe(200);
  if (!submission.data.workflow) throw new Error('Submitted workflow missing');
  const review = await action(checker, 'review', submission.data.workflow.version);
  expect(review.status).toBe(200);
  expect(review.data.review?.issues).toEqual([]);
  if (!review.data.review) throw new Error('Fixture journal is missing server review');
  const approval = {
    revision: submission.data.workflow.revision,
    reviewId: review.data.review.id,
    expectedDigest: review.data.review.digest,
    executor: 'preparer',
  };
  const self = await action(maker, 'approve', submission.data.workflow.version, approval);
  expect(self.data.code).toBe('JOURNAL_SELF_APPROVAL');
  const approved = await action(checker, 'approve', submission.data.workflow.version, approval);
  expect(approved.status).toBe(200);
  if (!approved.data.workflow) throw new Error('Approved workflow missing');
  return { workflow: approved.data.workflow, action };
}

async function control(path: string) {
  expect(await controlStatus(path)).toBe(204);
}

async function controlStatus(path: string) {
  const response = await fetch('http://127.0.0.1:' + String(Number(webPort) + 1) + '/' + path, {
    method: 'POST',
    headers: { 'x-local-fixture-key': process.env.ERP_BROWSER_CONTROL_KEY ?? '' },
  });
  return response.status;
}

test('rejects expired approval and keeps the same two-person review before reversal', async ({
  browser,
}) => {
  const maker = await login(browser, 'preparer');
  const checker = await login(browser, 'checker');
  await verifyFixtureSession(maker.page);
  await verifyFixtureSession(checker.page);
  const expired = await prepareReview(
    maker.page,
    checker.page,
    'Expiry boundary fixture',
    today(),
    '50.10',
  );
  await control('expire-receipt/' + expired.workflow.id);
  await maker.page.goto(maker.base + '/journals/' + expired.workflow.id);
  await expect(maker.page.getByText('Approval expired', { exact: true })).toBeVisible();
  await expect(maker.page.getByRole('button', { name: 'Post journal', exact: true })).toHaveCount(
    0,
  );
  await maker.page.getByRole('button', { name: 'Withdraw', exact: true }).click();
  await maker.page
    .getByLabel('Reason', { exact: true })
    .fill('The expired fixture approval must be reviewed again');
  await maker.page.getByRole('button', { name: 'Confirm withdraw' }).click();
  await expect(maker.page.getByRole('button', { name: 'Submit journal' })).toBeVisible();
  await maker.page.getByRole('button', { name: 'Submit journal' }).click();
  await expect(maker.page.getByText('Awaiting approval', { exact: true })).toBeVisible();
  await checker.page.goto(checker.base + '/journals/' + expired.workflow.id);
  await approve(checker.page);
  await maker.page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await maker.page.getByRole('button', { name: 'Post journal', exact: true }).click();
  const posted = maker.page.getByRole('link', { name: 'Open posted journal' });
  await expect(posted).toHaveAttribute('href', /\/posted\/[0-9a-f-]+$/);
  const originalPath = await posted.getAttribute('href');
  if (!originalPath) throw new Error('The posted journal is missing its ledger link');
  await posted.click();
  await expect(maker.page).toHaveURL(origin + originalPath);
  await maker.page.getByRole('button', { name: 'Request reversal' }).click();
  await maker.page
    .getByLabel('Reversal reason')
    .fill('Reverse the synthetic office reimbursement in full');
  await maker.page.getByRole('button', { name: 'Create reversal draft' }).click();
  await maker.page.getByRole('button', { name: 'Generate review' }).click();
  await expect(
    maker.page.getByRole('table', { name: 'Resolved accounting effects' }),
  ).toBeVisible();
  await maker.page.getByRole('button', { name: 'Submit journal' }).click();
  await expect(maker.page.getByText('Awaiting approval', { exact: true })).toBeVisible();
  const reversal = new URL(maker.page.url()).pathname.split('/').at(-1) ?? '';
  await checker.page.goto(checker.base + '/journals/' + reversal);
  await approve(checker.page, 'approver');
  await checker.page.getByRole('button', { name: 'Post journal', exact: true }).click();
  const postedReversal = checker.page.getByRole('link', { name: 'Open posted journal' });
  await expect(postedReversal).toHaveAttribute('href', /\/posted\/[0-9a-f-]+$/);
  const reversalPath = await postedReversal.getAttribute('href');
  if (!reversalPath) throw new Error('The posted reversal is missing its ledger link');
  expect(reversalPath).not.toBe(originalPath);
  await postedReversal.click();
  await expect(checker.page).toHaveURL(origin + reversalPath);
  await expect(checker.page.getByRole('link', { name: 'Open original journal' })).toHaveAttribute(
    'href',
    originalPath,
  );
  await maker.page.goto(originalPath);
  await expect(maker.page.getByRole('link', { name: 'Open reversal journal' })).toHaveAttribute(
    'href',
    reversalPath,
  );
  await maker.context.close();
  await checker.context.close();
});

test('uses later-page running balances and rejects stale or unauthorised continuations', async ({
  browser,
}) => {
  const maker = await login(browser, 'preparer');
  const checker = await login(browser, 'checker');
  await verifyFixtureSession(maker.page);
  await verifyFixtureSession(checker.page);
  const year = today().slice(0, 4);
  const first = await prepareReview(
    maker.page,
    checker.page,
    'First report movement',
    year + '-01-11',
    '30',
  );
  expect((await first.action(maker.page, 'post', first.workflow.version)).status).toBe(200);
  const second = await prepareReview(
    maker.page,
    checker.page,
    'Second report movement',
    year + '-01-13',
    '50',
  );
  expect((await second.action(maker.page, 'post', second.workflow.version)).status).toBe(200);
  async function accountPage(page: Page, base: string) {
    await page.route('**/api/erp/accounting/ledger/account?*', async (route) => {
      const url = new URL(route.request().url());
      url.searchParams.set('limit', '1');
      await route.fulfill({ response: await route.fetch({ url: url.href }) });
    });
    await page.goto(base + '/ledger');
    await chooseOption(page.getByLabel('Account', { exact: true }), {
      label: '7100 · Travel office expense',
    });
    await page.getByLabel('From', { exact: true }).fill(year + '-01-10');
    await page.getByLabel('To', { exact: true }).fill(year + '-01-31');
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page.getByRole('table', { name: 'General Ledger movements' })).toBeVisible();
  }
  await accountPage(maker.page, maker.base);
  await maker.page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(
    maker.page
      .getByRole('table', { name: 'General Ledger movements' })
      .getByText('80.0000', { exact: true }),
  ).toBeVisible();
  await maker.page.getByRole('button', { name: 'Previous', exact: true }).click();
  const otherTab = await maker.context.newPage();
  await otherTab.goto(maker.base);
  const backdated = await prepareReview(
    otherTab,
    checker.page,
    'Backdated report movement',
    year + '-01-10',
    '10',
  );
  expect((await backdated.action(otherTab, 'post', backdated.workflow.version)).status).toBe(200);
  await maker.page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(maker.page.getByText('The ledger changed', { exact: true })).toBeVisible();
  await maker.page.getByRole('button', { name: 'Refresh report' }).click();
  await expect(
    maker.page
      .getByRole('table', { name: 'General Ledger movements' })
      .getByText('10/01/' + year, { exact: true }),
  ).toBeVisible();
  const reader = await login(browser, 'reader');
  await accountPage(reader.page, reader.base);
  let started!: () => void, resume!: () => void;
  const pending = new Promise<void>((resolve) => {
    started = resolve;
  });
  const release = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await reader.page.route(
    '**/api/erp/accounting/ledger/account?*',
    async (route) => {
      started();
      await release;
      await route.fallback();
    },
    { times: 1 },
  );
  const rejection = reader.page.waitForResponse(
    (r) => r.url().includes('/ledger/account?') && r.status() >= 400,
  );
  await reader.page.getByRole('button', { name: 'Next', exact: true }).click();
  await pending;
  try {
    await control('revoke-ledger-reader');
  } finally {
    resume();
  }
  const denied = await rejection;
  expect(denied.status()).toBe(403);
  expect(((await denied.json()) as { code: string }).code).toBe('INSUFFICIENT_PERMISSIONS');
  await expect(reader.page.getByText('Access restricted', { exact: true })).toBeVisible();
  await expect(reader.page.getByRole('table', { name: 'General Ledger movements' })).toHaveCount(0);
  await maker.context.close();
  await checker.context.close();
  await reader.context.close();
});

test('saves hotel and incentive invoices and revises a quotation in their registers', async ({
  browser,
}) => {
  const { context, page, base } = await login(browser, 'preparer');
  const tag = String(Date.now());
  await verifyFixtureSession(page);
  const hotel = await localApi(page, 'travel/ticketing/masters', 'POST', {
    operationId: crypto.randomUUID(),
    kind: 'hotel',
    code: 'H' + tag,
    name: 'Test hotel ' + tag,
  });
  expect(hotel.status).toBe(201);
  await sidebarLink(page, 'Invoices', 'Hotel Invoice');
  await page.getByRole('link', { name: 'New invoice' }).click();
  await page.getByLabel('Client name').fill('Hotel client ' + tag);
  await page
    .getByRole('combobox', { name: 'Hotel', exact: true })
    .selectOption({ label: 'H' + tag + ' · Test hotel ' + tag });
  await page.getByLabel('Check-in').fill('2026-12-14');
  await page.getByLabel('Check-out').fill('2026-12-16');
  await expect(page.getByLabel('Nights')).toHaveValue('2');
  await page.getByLabel('Costing (MYR)', { exact: true }).fill('250.10');
  await page.getByLabel('Selling (MYR)', { exact: true }).fill('310.30');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByLabel('Invoice no.')).toHaveValue(/^HOT-/);
  await page.getByRole('link', { name: 'Data List' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Hotel client ' + tag })).toContainText(
    '310.3000',
  );

  await sidebarLink(page, 'Invoices', 'Incentive Invoice');
  await page.getByRole('link', { name: 'New invoice' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Incentive client ' + tag);
  await page.getByLabel('Description', { exact: true }).fill('Agency incentive');
  await page.getByLabel('Quantity').fill('2');
  await page.getByLabel('Unit amount').fill('33.15');
  await page.getByLabel('Line tax').fill('1.20');
  await page.getByRole('button', { name: 'Add line' }).click();
  await expect(page.locator('.contra-totals dd').last()).toHaveText('67.5');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByLabel('Invoice no.')).toHaveValue(/^INC-/);
  await page.getByRole('link', { name: 'Data List' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Incentive client ' + tag })).toContainText(
    '67.5000',
  );

  await sidebarLink(page, 'Invoices', 'Quotation');
  await page.getByRole('link', { name: 'New quotation' }).click();
  await page.getByLabel('Passenger name').fill('Quote passenger ' + tag);
  await page.getByLabel('Description', { exact: true }).fill('Air travel');
  await page.getByLabel('Quantity').fill('2');
  await page.getByLabel('Unit amount').fill('105.25');
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByLabel('Discount').fill('10.50');
  await page.getByLabel('Tax amount').fill('5');
  await page.getByLabel('Proposed advance').fill('20');
  await expect(page.locator('.contra-totals dd').last()).toHaveText('185');
  await expect(page.getByRole('button', { name: 'Save draft' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByLabel('Quotation no.')).toHaveValue(/^QUO-/);
  await page.getByRole('combobox', { name: 'Status' }).selectOption('sent');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Revision 2', { exact: true })).toBeVisible();
  await page.goto(base + '/quotations');
  await expect(page.getByRole('row').filter({ hasText: 'Quote passenger ' + tag })).toContainText(
    'sent',
  );
  await context.close();
});

test('voucher validation targets the right field and preserves an empty date', async ({
  browser,
}) => {
  const { page, context } = await login(browser, 'preparer');
  await page.waitForURL('**/workspace/*/*');
  const base = new URL(page.url()).pathname;
  page.on('dialog', async (dialog) => {
    if (dialog.type() === 'beforeunload') await dialog.accept();
    else await dialog.dismiss();
  });
  const writes: string[] = [];
  await page.route('**/api/erp/accounting/journal-workflows**', async (route) => {
    const method = route.request().method();
    if (method === 'GET') return route.continue();
    writes.push(method);
    await route.abort();
  });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const kind of ['payment', 'receive', 'contra']) {
      await page.goto(base + '/' + kind + '-vouchers/new');
      const form = page.locator('form.journal-daily-entry');
      const date = form.locator('input[name="accountingDate"]');
      await expect(form.locator('label .required-mark')).toHaveCount(kind === 'contra' ? 1 : 2);
      await date.fill('');
      await expect(form.getByLabel('Backdate reason')).toHaveCount(0);
      await form.getByRole('button', { name: 'Save draft' }).click();
      await expect(date).toBeFocused();
      await expect(date).toHaveAttribute('aria-invalid', 'true');
      await expect(form.getByText('Choose the voucher date.')).toBeVisible();
      await date.fill('2001-01-01');
      await expect(form.getByLabel('Backdate reason')).toBeVisible();
      await form.getByRole('button', { name: 'Save draft' }).click();
      await expect(form.locator('input[name="backdateReason"]')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      if (kind !== 'contra') {
        await expect(form.locator('input[data-validation-field="funding"]')).toHaveAttribute(
          'aria-invalid',
          'true',
        );
        await expect(form.locator('input[name="description"][aria-invalid="true"]')).toHaveCount(
          kind === 'payment' ? 1 : 0,
        );
        await form.locator('input[name="amount"]').fill('1.23456');
        await form.getByRole('button', { name: 'Add line' }).click();
        await expect(form.locator('input[name="amount"]')).toHaveAttribute('aria-invalid', 'true');
        await expect(form.locator('input[name="party"]')).toBeFocused();
      }
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(390);
    }
    await page.goto(base + '/journals/new');
    await page.getByLabel('Line 2 amount').fill('10');
    await page.getByRole('button', { name: 'Save draft' }).first().click();
    await expect(page.getByLabel('Line 2 account')).toBeFocused();
    await expect(page.getByLabel('Line 1 account')).not.toHaveAttribute('aria-invalid', 'true');
    expect(writes).toEqual([]);
  } finally {
    await context.close();
  }
});

test('payment voucher balances multiple payee lines and posts after approval', async ({
  browser,
}) => {
  const maker = await login(browser, 'preparer');
  const checker = await login(browser, 'checker');
  const title = 'Payment voucher acceptance ' + String(Date.now());
  await sidebarLink(maker.page, 'Expenses', 'Payment Voucher');
  await maker.page.getByRole('link', { name: 'New voucher' }).click();
  await chooseOption(maker.page.getByRole('combobox', { name: 'Payment from / credit account' }), {
    label: '1111 · Ticket settlement bank',
  });
  await expect(maker.page.getByLabel('Ledger balance on entry date')).toHaveValue(/^MYR /);
  await maker.page.getByLabel('Reference', { exact: true }).fill(title);
  for (const [payee, amount] of [
    ['Utility provider', '30.10'],
    ['Office provider', '14.55'],
  ] as const) {
    await maker.page.getByLabel('Payee', { exact: true }).fill(payee);
    await chooseOption(maker.page.getByRole('combobox', { name: 'Debit account', exact: true }), {
      label: '7100 · Travel office expense',
    });
    await maker.page.getByLabel('Debit amount', { exact: true }).fill(amount);
    await maker.page.getByRole('button', { name: 'Add line' }).click();
  }
  await expect(maker.page.locator('.contra-totals dd').last()).toHaveText('44.65');
  await maker.page.getByRole('button', { name: 'Save draft' }).click();
  await expect(maker.page.getByRole('button', { name: 'Submit journal' })).toBeVisible();
  const path = new URL(maker.page.url()).pathname;
  await maker.page.getByRole('button', { name: 'Submit journal' }).click();
  await expect(maker.page.getByText('Awaiting approval', { exact: true }).first()).toBeVisible();
  await checker.page.goto(path);
  await expect(checker.page.getByRole('cell', { name: 'Utility provider' })).toBeVisible();
  await approve(checker.page, 'approver');
  await checker.page.getByRole('button', { name: 'Post journal', exact: true }).click();
  await expect(checker.page.getByText(/^Posted as /)).toBeVisible();
  await checker.page.getByRole('link', { name: 'Data List', exact: true }).click();
  await expect(checker.page.getByRole('row').filter({ hasText: title })).toContainText('posted');
  await maker.page.goto(maker.base + '/journals');
  await expect(maker.page.getByRole('row').filter({ hasText: title })).toHaveCount(0);
  await maker.context.close();
  await checker.context.close();
});

test('contra voucher validates eligible accounts and posts through independent approval', async ({
  browser,
}) => {
  const maker = await login(browser, 'preparer');
  const checker = await login(browser, 'checker');
  const label = 'Contra acceptance ' + String(Date.now());
  await sidebarLink(maker.page, 'Banking', 'Contra Voucher');
  await maker.page.getByRole('link', { name: 'New voucher' }).click();
  await expect(maker.page.getByLabel('Voucher no.')).toHaveValue('Assigned on posting');
  await expect(maker.page.getByLabel('Fiscal year')).toHaveValue(/P07/);
  await maker.page.getByLabel('Account', { exact: true }).fill('1011');
  const account = maker.page.getByRole('combobox', { name: 'Account', exact: true });
  await chooseOption(account, { label: '1011 · Ticket cash desk' });
  const eligible = await openChoices(account);
  await expect(eligible.getByRole('option', { name: /1011/ })).toBeVisible();
  await expect(eligible.getByRole('option', { name: /7100/ })).toHaveCount(0);
  await account.press('Escape');
  const cashId = await account.getAttribute('data-selected-value');
  await maker.page.getByLabel('Details', { exact: true }).fill(label);
  await maker.page.getByLabel('Debit amount').fill('125.15');
  await maker.page.getByRole('button', { name: 'Add line' }).click();
  await maker.page.getByRole('button', { name: 'Save draft' }).click();
  await expect(
    maker.page.getByRole('alert').filter({ hasText: 'Add balanced debit and credit lines' }),
  ).toBeVisible();
  await maker.page.getByLabel('Account', { exact: true }).fill('1111');
  await chooseOption(account, { label: '1111 · Ticket settlement bank' });
  const bankId = await account.getAttribute('data-selected-value');
  await maker.page.getByLabel('Credit amount').fill('125.15');
  await maker.page.getByRole('button', { name: 'Add line' }).click();
  await expect(maker.page.locator('.contra-totals dd').first()).toHaveText('0');

  const lines = [
    {
      accountId: cashId,
      direction: 'debit',
      amount: '125.15',
      currency: 'MYR',
      classification: 'asset',
    },
    {
      accountId: bankId,
      direction: 'credit',
      amount: '125.15',
      currency: 'MYR',
      classification: 'asset',
    },
  ];
  const draft = {
    voucherKind: 'contra',
    accountingDate: today(),
    businessDate: today(),
    description: label,
    lines,
  };
  const unbalanced = await localApi(maker.page, workflow, 'POST', {
    operationId: crypto.randomUUID(),
    draft: { ...draft, lines: lines.slice(0, 1) },
  });
  expect(unbalanced.status).toBe(422);
  expect(unbalanced.data.code).toBe('INVALID_CONTRA_VOUCHER');
  const accountList = await localApi(maker.page, 'accounting/accounts?search=7100');
  expect(accountList.status).toBe(200);
  expect(accountList.data.items).toHaveLength(1);
  const nonCash = await localApi(maker.page, workflow, 'POST', {
    operationId: crypto.randomUUID(),
    draft: {
      ...draft,
      lines: [{ ...lines[0], accountId: accountList.data.items?.[0]?.id }, lines[1]],
    },
  });
  expect(nonCash.status).toBe(422);
  expect(nonCash.data.code).toBe('CONTRA_ACCOUNT_INELIGIBLE');

  await maker.page.getByRole('button', { name: 'Save draft' }).click();
  await expect(maker.page.getByRole('button', { name: 'Submit journal' })).toBeVisible();
  const path = new URL(maker.page.url()).pathname;
  const id = path.split('/').at(-1) ?? '';
  expect(id).toMatch(/^[a-f0-9-]{36}$/);
  const { voucherKind: _voucherKind, ...generalDraft } = draft;
  const changedKind = await localApi(maker.page, workflow + '/' + id + '/draft', 'PATCH', {
    operationId: crypto.randomUUID(),
    expectedVersion: 1,
    draft: generalDraft,
  });
  expect(changedKind.status).toBe(422);
  expect(changedKind.data.code).toBe('CONTRA_VOUCHER_KIND_IMMUTABLE');

  await maker.page.getByRole('button', { name: 'Submit journal' }).click();
  await expect(maker.page.getByText('Awaiting approval', { exact: true }).first()).toBeVisible();
  await expect(
    maker.page.getByRole('button', { name: 'Approve journal', exact: true }),
  ).toHaveCount(0);
  await checker.page.goto(path);
  await approve(checker.page, 'approver');
  await checker.page.getByRole('button', { name: 'Post journal', exact: true }).click();
  await expect(checker.page.getByText(/^Posted as /)).toBeVisible();
  await checker.page.getByRole('link', { name: 'Data List', exact: true }).click();
  const row = checker.page.getByRole('row').filter({ hasText: label });
  await expect(row).toContainText('posted');
  await expect(row).not.toContainText('Pending posting');
  await maker.context.close();
  await checker.context.close();
});

test('receive voucher posts incoming funds and filters its own register', async ({ browser }) => {
  const maker = await login(browser, 'preparer');
  const checker = await login(browser, 'checker');
  const title = 'Receive voucher acceptance ' + String(Date.now());
  await sidebarLink(maker.page, 'Collections', 'Receive Voucher');
  await maker.page.getByRole('link', { name: 'New voucher' }).click();
  const deposit = maker.page.getByRole('combobox', { name: 'Receive to / debit account' });
  await chooseOption(deposit, { label: '1111 · Ticket settlement bank' });
  await expect(maker.page.getByLabel('Ledger balance on entry date')).toHaveValue(/^MYR /);
  await maker.page.getByLabel('Reference', { exact: true }).fill(title);
  const credit = maker.page.getByRole('combobox', { name: 'Credit account', exact: true });
  for (const [payer, account, amount] of [
    ['Service client', '4111 · Ticket selling income', '18.10'],
    ['Office rebate provider', '7100 · Travel office expense', '25.55'],
  ] as const) {
    await maker.page.getByLabel('Received from', { exact: true }).fill(payer);
    await chooseOption(credit, { label: account });
    await maker.page.getByLabel('Credit amount', { exact: true }).fill(amount);
    await maker.page.getByRole('button', { name: 'Add line' }).click();
  }
  await expect(maker.page.locator('.contra-totals dd').last()).toHaveText('43.65');

  const invalid = await localApi(maker.page, workflow, 'POST', {
    operationId: crypto.randomUUID(),
    draft: {
      voucherKind: 'receive',
      accountingDate: today(),
      businessDate: today(),
      description: 'Unbalanced receipt',
      lines: [
        {
          accountId: await deposit.getAttribute('data-selected-value'),
          direction: 'debit',
          amount: '10',
          currency: 'MYR',
          classification: 'asset',
        },
        {
          accountId: (await localApi(maker.page, 'accounting/accounts?search=7100')).data.items?.[0]
            ?.id,
          direction: 'credit',
          amount: '9',
          currency: 'MYR',
          classification: 'expense',
          payer: 'Synthetic payer',
        },
      ],
    },
  });
  expect(invalid.status).toBe(422);
  expect(invalid.data.code).toBe('INVALID_RECEIVE_VOUCHER');
  const controls = await localApi(maker.page, 'accounting/accounts?search=1211');
  expect(controls.status).toBe(200);
  const controlId = controls.data.items?.[0]?.id;
  expect(controlId).toBeTruthy();
  const controlCredit = await localApi(maker.page, workflow, 'POST', {
    operationId: crypto.randomUUID(),
    draft: {
      voucherKind: 'receive',
      accountingDate: today(),
      businessDate: today(),
      description: 'Direct control credit',
      lines: [
        {
          accountId: await deposit.getAttribute('data-selected-value'),
          direction: 'debit',
          amount: '10',
          currency: 'MYR',
          classification: 'asset',
        },
        {
          accountId: controlId,
          direction: 'credit',
          amount: '10',
          currency: 'MYR',
          classification: 'asset',
          payer: 'Synthetic payer',
        },
      ],
    },
  });
  expect(controlCredit.status).toBe(422);
  expect(controlCredit.data.code).toBe('RECEIVE_VOUCHER_ACCOUNT_INELIGIBLE');

  await maker.page.getByRole('button', { name: 'Save draft' }).click();
  await expect(maker.page.getByRole('button', { name: 'Submit journal' })).toBeVisible();
  const path = new URL(maker.page.url()).pathname;
  await maker.page.getByRole('button', { name: 'Submit journal' }).click();
  await expect(maker.page.getByText('Awaiting approval', { exact: true }).first()).toBeVisible();
  await expect(
    maker.page.getByRole('button', { name: 'Approve journal', exact: true }),
  ).toHaveCount(0);
  await checker.page.goto(path);
  await expect(checker.page.getByRole('cell', { name: 'Service client' })).toBeVisible();
  await approve(checker.page, 'approver');
  await checker.page.getByRole('button', { name: 'Post journal', exact: true }).click();
  await expect(checker.page.getByText(/^Posted as /)).toBeVisible();
  await checker.page.getByRole('link', { name: 'Data List', exact: true }).click();

  const row = checker.page.getByRole('row').filter({ hasText: title });
  const preparerFilter = checker.page.getByRole('combobox', { name: 'Prepared by', exact: true });
  await expect(preparerFilter.locator('option:checked')).toHaveText('Demo checker');
  await expect(row).toHaveCount(0);
  await preparerFilter.selectOption({ label: 'Demo preparer' });
  await checker.page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(row).toContainText('MYR 43.6500');
  await expect(row).toContainText('posted');
  await expect(row).toContainText('7100 · Travel office expense');
  await checker.page.getByRole('checkbox', { name: 'Filter by date' }).check();
  await checker.page.getByLabel('From date').fill(today());
  await checker.page.getByLabel('To date').fill(today());
  await checker.page
    .getByRole('combobox', { name: 'Receive to', exact: true })
    .selectOption({ label: '1111 · Ticket settlement bank' });
  await chooseOption(checker.page.getByRole('combobox', { name: 'Credit account', exact: true }), {
    label: '7100 · Travel office expense',
  });
  await checker.page
    .getByRole('combobox', { name: 'Prepared by', exact: true })
    .selectOption({ label: 'Demo preparer' });
  const status = checker.page.getByRole('combobox', { name: 'Status', exact: true });
  await status.selectOption('yes');
  const search = checker.page.getByRole('button', { name: 'Search', exact: true });
  await search.click();
  await expect(checker.page.getByText('No receive vouchers match these filters')).toBeVisible();
  await status.selectOption('no');
  await search.click();
  await expect(row).toBeVisible();
  await checker.page.evaluate(() => {
    window.print = () => {
      document.documentElement.dataset.printRequested = 'true';
    };
  });
  await checker.page.getByRole('button', { name: 'Print page' }).click();
  await expect(checker.page.locator('html')).toHaveAttribute('data-print-requested', 'true');
  await checker.page.emulateMedia({ media: 'print' });
  await expect(search).toBeHidden();
  await expect(row).toBeVisible();
  await maker.context.close();
  await checker.context.close();
});

test('tax invoice draft calculates totals, saves revisions and filters the register', async ({
  browser,
}) => {
  const { context, page } = await login(browser, 'preparer');
  const tag = String(Date.now());
  const passenger = 'Tax invoice passenger ' + tag;
  const entryDate = today();
  await verifyFixtureSession(page);
  const sector = await localApi(page, 'travel/ticketing/masters', 'POST', {
    operationId: crypto.randomUUID(),
    kind: 'sector',
    code: 'SE' + tag,
    name: 'Invoice sector',
  });
  const carrier = await localApi(page, 'travel/ticketing/masters', 'POST', {
    operationId: crypto.randomUUID(),
    kind: 'carrier',
    code: 'CA' + tag,
    name: 'Invoice carrier',
  });
  expect(sector.status).toBe(201);
  expect(carrier.status).toBe(201);
  await sidebarLink(page, 'Invoices', 'Tax Invoice');
  await expect(page.getByRole('heading', { name: 'Tax Invoice', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Data List', exact: true })).toBeVisible();
  await page.getByLabel('Passenger name').fill(passenger);
  await page.getByLabel('Entry date').fill(entryDate);
  await page
    .getByRole('combobox', { name: 'Sector', exact: true })
    .selectOption({ label: 'SE' + tag + ' · Invoice sector' });
  await page
    .getByRole('combobox', { name: 'Carrier', exact: true })
    .selectOption({ label: 'CA' + tag + ' · Invoice carrier' });
  await page.getByLabel('Departure date and time').fill(entryDate + 'T11:30');
  await page.getByLabel('Return date and time').fill(entryDate + 'T18:45');
  await page.getByLabel('Description', { exact: true }).fill('Travel service');
  await page.getByLabel('Quantity').fill('2');
  await page.getByLabel('Unit amount (MYR)', { exact: true }).fill('125.15');
  await expect(page.getByLabel('Line total (MYR)', { exact: true })).toHaveValue('250.3');
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByLabel('Discount', { exact: true }).fill('10.30');
  await page.getByLabel('Tax amount', { exact: true }).fill('12.00');
  await page.getByLabel('Advance shown on draft').fill('52.00');
  await expect(page.getByText('5.00%', { exact: true })).toBeVisible();
  await expect(page.locator('.contra-totals dd').last()).toHaveText('200');

  const draft = {
    kind: 'tax-invoice',
    entryDate,
    status: 'draft',
    passengerName: 'Invalid draft',
    lines: [{ description: 'Travel service', quantity: '2', unitAmount: '125.15' }],
    discount: '10.30',
    taxAmount: '12.00',
    advanceAmount: '252.01',
  };
  const excessiveAdvance = await localApi(page, 'travel/ticketing/vouchers', 'POST', {
    operationId: crypto.randomUUID(),
    draft,
  });
  expect(excessiveAdvance.status).toBe(422);
  expect(excessiveAdvance.data.code).toBe('COMMERCIAL_VOUCHER_INVALID');
  const fiscalStatus = await localApi(page, 'travel/ticketing/vouchers', 'POST', {
    operationId: crypto.randomUUID(),
    draft: { ...draft, status: 'issued', advanceAmount: '52' },
  });
  expect(fiscalStatus.status).toBe(422);
  expect(fiscalStatus.data.code).toBe('VALIDATION_ERROR');

  await page.getByRole('button', { name: 'Save draft' }).click();
  const reference = page.getByLabel('Draft invoice reference');
  await expect(reference).toHaveValue(/^TAX-DRAFT-/);
  await expect(page.getByLabel('Return date and time')).toHaveValue(entryDate + 'T18:45');
  const savedNumber = await reference.inputValue();
  await expect(page.getByRole('combobox', { name: 'Status', exact: true })).toHaveValue('draft');
  await page.getByRole('button', { name: 'Save for MyInvois review' }).click();
  await expect(page.getByText('Revision 2', { exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Status', exact: true })).toHaveValue(
    'ready_for_review',
  );
  await expect(reference).toHaveValue(savedNumber);

  const row = page.getByRole('row').filter({ hasText: passenger });
  await expect(row).toContainText('252.0000');
  await expect(row).toContainText('52.0000');
  await expect(row).toContainText('200.0000');
  await expect(row).toContainText('Invoice sector');
  await expect(row).toContainText('Invoice carrier');
  await expect(row).toContainText('ready for review');
  await page.getByLabel('Find invoices').fill(savedNumber);
  await page
    .getByRole('combobox', { name: 'Filter by sector', exact: true })
    .selectOption({ label: 'SE' + tag + ' · Invoice sector' });
  await page
    .getByRole('combobox', { name: 'Filter by carrier', exact: true })
    .selectOption({ label: 'CA' + tag + ' · Invoice carrier' });
  await page.getByLabel('Invoice date to').fill('2000-01-01');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText('No matching vouchers', { exact: true })).toBeVisible();
  await page.getByLabel('Invoice date to').fill(entryDate);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(row).toBeVisible();
  await context.close();
});

test('recovers sign-in and financial reads after owned dependency interruptions', async ({
  browser,
}, testInfo) => {
  test.skip(process.env.ERP_TEST_RELIABILITY !== '1', 'Requires task-owned loopback relays');
  test.setTimeout(120000);
  const context = await browser.newContext({ baseURL: origin });
  const page = await context.newPage();
  const evidence: unknown[] = [];
  async function fault(path: string) {
    const res = await fetch(
      'http://127.0.0.1:' + String(Number(webPort) + 1) + '/reliability/' + path,
      {
        method: 'POST',
        headers: { 'x-local-fixture-key': process.env.ERP_BROWSER_CONTROL_KEY ?? '' },
      },
    );
    expect(res.status).toBe(200);
    return res.json() as Promise<{ health?: number[] }>;
  }
  try {
    await page.goto('/sign-in');
    evidence.push(await fault('observe'));
    await fault('auth/pause');
    try {
      const failed = page.waitForResponse(
        (r) => r.url().endsWith('/api/session') && r.request().method() === 'POST',
      );
      await signIn(page, 'preparer');
      const res = await failed;
      const body = (await res.json()) as { code: string; correlationId: string };
      expect(res.status()).toBe(503);
      expect(body.code).toBe('AUTH_UNAVAILABLE');
      expect(body.correlationId).toBe(res.request().headers()['x-correlation-id']);
      expect(body.correlationId).toBe(res.headers()['x-correlation-id']);
      await expect(page.getByText('Service unavailable', { exact: true })).toBeVisible();
      evidence.push({ operation: 'sign-in', status: res.status(), ...body });
    } finally {
      await fault('auth/resume');
    }
    await signIn(page, 'preparer');
    await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
    await expect(page.getByLabel('Legal company')).not.toHaveValue('');
    const date = today();
    const query =
      'travel/ticketing/reports/dashboard?' +
      new URLSearchParams({ asOf: date, from: date, to: date }).toString();
    const read = () => localApi(page, query);
    const baseline = await read();
    expect(baseline.status).toBe(200);
    const base = new URL(page.url()).pathname;
    const apply = page.getByRole('button', { name: 'Apply dates' });
    const metric = page.getByTestId('ticket-cash');
    const failingReport = () =>
      page.waitForResponse(
        (response) =>
          response.url().includes('/travel/ticketing/reports/dashboard?') &&
          response.status() === 503,
      );
    await fault('report-lock/pause');
    try {
      const pending = failingReport();
      await page.goto(
        base +
          '/ticket-dashboard?' +
          new URLSearchParams({ asOf: date, from: date, to: date }).toString(),
      );
      await expect(page.getByText('Loading balances', { exact: true })).toBeVisible();
      await expect(metric).toHaveCount(0);
      const blocked = await pending;
      const body = (await blocked.json()) as { code: string; correlationId: string };
      expect(body).toMatchObject({
        code: 'TICKET_READ_INTERRUPTED',
        correlationId: expect.any(String),
      });
      await expect(
        page.getByText('The report was interrupted. Refresh it to retrieve the figures.'),
      ).toBeVisible();
      await expect(metric).toHaveCount(0);
      evidence.push({
        name: 'report-lock',
        status: blocked.status(),
        code: body.code,
        correlation: body.correlationId,
        loadingShown: true,
        metricsVisibleAfterFailure: await metric.count(),
      });
    } finally {
      await fault('report-lock/resume');
    }
    await apply.click();
    await expect(metric).toBeVisible();
    const cashBefore = await metric.innerText();
    expect(await read()).toEqual(baseline);
    for (const [name, code] of [
      ['api', 'ERP_UNAVAILABLE'],
      ['database', 'DATABASE_UNAVAILABLE'],
      ['pool', 'DATABASE_UNAVAILABLE'],
    ] as const) {
      await fault(name + '/pause');
      try {
        const observation = await fault('observe');
        expect(observation.health).toEqual([200, name === 'api' ? 200 : 503]);
        const pending = failingReport();
        await apply.click();
        const failed = await pending;
        const body = (await failed.json()) as { code: string; correlationId: string };
        expect(body).toMatchObject({ code, correlationId: expect.any(String) });
        expect(body.correlationId).toBe(failed.headers()['x-correlation-id']);
        expect(body.correlationId).toBe(failed.request().headers()['x-correlation-id']);
        expect(body).not.toHaveProperty('cashBankBalance');
        await expect(page.getByText('Service unavailable', { exact: true })).toBeVisible();
        for (const id of ['ticket-cash', 'ticket-ar', 'ticket-ap', 'ticket-total'])
          await expect(page.getByTestId(id)).toHaveCount(0);
        evidence.push({
          name,
          observation,
          status: failed.status(),
          code: body.code,
          correlation: body.correlationId,
          financialMetricsVisible: false,
        });
      } finally {
        await fault(name + '/resume');
      }
      const ready = await fault('observe');
      expect(ready.health).toEqual([200, 200]);
      await apply.click();
      await expect(metric).toHaveText(cashBefore);
      const recovered = await read();
      expect(recovered).toEqual(baseline);
      const report = recovered.data as unknown as {
        companyId: string;
        version: string;
        cashBankBalance: string | null;
        asOf: string;
      };
      evidence.push({
        name,
        ready,
        version: report.version,
        company: report.companyId,
        cutoff: report.asOf,
        cash: report.cashBankBalance,
      });
    }
  } finally {
    await writeFile(
      testInfo.outputPath('reliability-observations.json'),
      JSON.stringify(evidence, null, 2),
    );
    await testInfo.attach('reliability-observations', {
      body: Buffer.from(JSON.stringify(evidence)),
      contentType: 'application/json',
    });
    await context.close();
  }
});

test('Settings opens a read-only client walkthrough and retires the staff session', async ({
  browser,
}) => {
  const staff = await login(browser, 'developer');
  try {
    const { page } = staff;
    await page.goto(staff.base + '/settings/client-demo');
    await page.getByRole('button', { name: 'Open demo dashboard' }).click();
    await expect(page).toHaveURL(/\/client-demo$/);
    const records: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.startsWith('/api/erp/')) records.push(request.url());
    });
    expect((await page.request.get('/api/session')).status()).toBe(401);
    await expect(page.getByText('Read-only client demo')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Ticket sales insights' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Weekly' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    for (const period of ['Monthly', 'Yearly']) {
      const button = page.getByRole('button', { name: period });
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await expect(
        page
          .getByRole('group', { name: 'Explore sample sales by date' })
          .getByRole('button')
          .first(),
      ).toBeVisible();
    }
    await page.getByRole('button', { name: 'Ticket Summary', exact: true }).click();
    await expect(page.getByText('6 tickets issued')).toBeVisible();
    await expect(
      page.getByRole('table', { name: 'Tickets by B2B agent and airline' }),
    ).toContainText('Meridian Holidays');
    await expect(
      page.getByRole('table', { name: 'Tickets by issuing staff and airline' }),
    ).toContainText('Aina Rahman');
    await page.getByLabel('Issue date').selectOption('2026-12-05');
    await expect(page.getByText('4 tickets issued')).toBeVisible();
    await page.getByRole('button', { name: 'Split payments', exact: true }).click();
    const payment = page.getByRole('row').filter({ hasText: 'DEMO-101' });
    await expect(payment.getByRole('cell')).toHaveText([
      'Meridian Holidays',
      '260.00',
      '700.00',
      '960.00',
    ]);
    await page.getByRole('button', { name: 'Refunds', exact: true }).click();
    const partial = page.getByRole('row').filter({ hasText: 'DEMO-R01' });
    await expect(partial.getByRole('cell')).toHaveText([
      'DEMO-101',
      'Partial',
      '300.00',
      '40.00',
      'Customer',
      '20.00',
      '240.00',
      '240.00',
      '0.00',
      '—',
    ]);
    const full = page.getByRole('row').filter({ hasText: 'DEMO-R02' });
    await expect(full.getByRole('cell')).toHaveText([
      'DEMO-102',
      'Full',
      '340.00',
      '30.00',
      'Agency',
      '0.00',
      '340.00',
      '0.00',
      '340.00',
      'Cash',
    ]);
    await page.getByRole('button', { name: 'Due List', exact: true }).click();
    await expect(page.getByRole('row').filter({ hasText: 'DEMO-102' })).toHaveCount(0);
    await page.getByRole('button', { name: 'DEMO-101' }).click();
    const receipt = page.getByRole('region', { name: 'Sample receipt details' });
    await expect(receipt.getByRole('definition').last()).toHaveText('RM 60.00');
    expect(records).toHaveLength(0);
    await page.getByRole('button', { name: 'End walkthrough' }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await page.goto('/client-demo');
    await expect(page).toHaveURL(/\/sign-in$/);
  } finally {
    await staff.context.close();
  }
});
