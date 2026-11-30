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
  await page.getByLabel('Email address').fill(who + '@workspace.example.invalid');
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

async function editor(page: Page, title: string, amount = '900719925474099.12', currency = 'MYR') {
  await page.getByRole('link', { name: 'Journals', exact: true }).click();
  await page.getByRole('link', { name: 'New journal', exact: true }).click();
  await page.getByLabel('Business date').fill(today());
  await page.getByLabel('Accounting date', { exact: true }).fill(today());
  await page.getByLabel('Description', { exact: true }).fill(title);
  await page.getByLabel('Description', { exact: true }).press('Tab');
  await expect(page.getByLabel('Backdate reason')).toBeFocused();
  await expect(page.getByRole('option', { name: /7100/ })).toHaveCount(2);
  await page
    .getByLabel('Line 1 account', { exact: true })
    .selectOption({ label: '7100 · Travel office expense' });
  await page
    .getByLabel('Line 2 account', { exact: true })
    .selectOption({ label: '1100 · Operating bank' });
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
  await maker.page.getByRole('link', { name: 'Accounting readiness', exact: true }).click();
  await expect(
    maker.page.getByRole('heading', { name: 'Accounting readiness', exact: true }),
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
  await checker.page.goto(checker.base + '/approvals');
  await checker.page.getByRole('link', { name: title, exact: true }).click();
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
  await expect(other.page.getByText('Posting is reserved for Demo preparer.')).toBeVisible();
  await verifyFixtureSession(other.page);
  const wrong = await localApi(other.page, workflow + '/' + id + '/post', 'POST', {
    operationId: crypto.randomUUID(),
    expectedVersion: 3,
  });
  expect(wrong.status).toBe(403);
  expect(wrong.data.code).toBe('INSUFFICIENT_PERMISSIONS');
  await maker.page.getByRole('button', { name: 'Refresh', exact: true }).click();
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
  await control('restart-web');
  await expect
    .poll(async () => (await maker.context.request.get('/api/session').catch(() => null))?.status())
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
  expect(((await (await reconciled).json()) as { receipt: PostedReceipt }).receipt).toMatchObject({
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
  await maker.page.screenshot({ path: testInfo.outputPath('posted-journal.png'), fullPage: true });
  await maker.page.getByRole('link', { name: 'General Ledger', exact: true }).click();
  await maker.page
    .getByLabel('Account', { exact: true })
    .selectOption({ label: '7100 · Travel office expense' });
  await maker.page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(maker.page.getByRole('table', { name: 'General Ledger movements' })).toBeVisible();
  await maker.page.screenshot({ path: testInfo.outputPath('general-ledger.png'), fullPage: true });
  await maker.page.getByRole('link', { name: 'Trial balance', exact: true }).click();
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
  expect(leave.type()).toBe('beforeunload');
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
  allowApproval();
  await click;
  await expect(
    checker.page.getByRole('alert').filter({ hasText: /changed|review/i }),
  ).toBeVisible();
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
  await guest.getByLabel('Email address').fill('preparer@workspace.example.invalid');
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
  expect(forbidden.status).toBe(404);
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
  await expect(maker.page.getByText('Accounting setup incomplete', { exact: true })).toBeVisible();
  await maker.page.getByRole('link', { name: 'Posted journals', exact: true }).first().click();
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
  items?: { id: string; code: string; classification: string }[];
  workflow?: DemoWorkflow;
  review?: DemoReview;
  code?: string;
}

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
  await maker.page.getByRole('link', { name: 'Open posted journal' }).click();
  const original = maker.page.url();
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
  await checker.page.getByRole('link', { name: 'Open posted journal' }).click();
  await expect(checker.page.getByRole('link', { name: 'Open original journal' })).toHaveAttribute(
    'href',
    new URL(original).pathname,
  );
  await maker.page.goto(original);
  await expect(maker.page.getByRole('link', { name: 'Open reversal journal' })).toBeVisible();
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
    await page
      .getByLabel('Account', { exact: true })
      .selectOption({ label: '7100 · Travel office expense' });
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
  await control('revoke-ledger-reader');
  await reader.page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(reader.page.getByText('Access restricted', { exact: true })).toBeVisible();
  await expect(reader.page.getByRole('table', { name: 'General Ledger movements' })).toHaveCount(0);
  await maker.context.close();
  await checker.context.close();
  await reader.context.close();
});
