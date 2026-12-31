// Read-only dashboard checks. Simulate report and notification edge cases in the browser.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { password } from './auth-fixture.mjs';
import { checkDashboard } from './dashboard-layout.mjs';

const web = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const { chromium, expect } = web('@playwright/test');
const { parseFinancialDecimal, formatFixedDecimal } = web('@erp/financial-math');
function display(raw, flip = false) {
  const value = parseFinancialDecimal(raw);
  return formatFixedDecimal(flip ? value.negated() : value, 2)
    .replace(/^-0\.00$/, '0.00')
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
const reportPath = 'travel/ticketing/reports/dashboard';
const approvalPath = 'accounting/payment-approvals';
const folder = process.env.RECON_SCREENSHOTS;
const browser = await chromium.launch({ headless: true });
const dates = '?from=2026-01-01&to=2026-12-26&asOf=2026-12-26';
const flags = process.argv.slice(2);
try {
  for (const name of ['MY', 'BD']) {
    if (flags.length && !flags.includes(name)) continue;
    const bd = name === 'BD';
    const origin = bd ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
    if (bd) assert(process.env.BD_PREVIEW_PASSWORD, 'Use the existing local BD test account');
    const page = await browser.newPage({
      ignoreHTTPSErrors: !bd,
      viewport: { width: 1600, height: 990 },
    });
    page.setDefaultTimeout(30000);
    const errors = [];
    const responseStatuses = [];
    page.on('response', (response) => {
      if (response.status() >= 400) responseStatuses.push(response.status());
    });
    page.on('pageerror', (error) => errors.push(error.name));
    const button = (name) => page.getByRole('button', { name, exact: true });
    const view = page.getByRole('region', { name: 'Control Reconciliation', exact: true });
    async function waitForControls() {
      try {
        await view.waitFor();
      } catch (error) {
        // Surface the state of a failed navigation without logging any account details.
        const state = {
          name,
          signIn: new URL(page.url()).pathname === '/sign-in',
          sections: await page.locator('[data-area]').count(),
          alerts: await page.getByRole('alert').count(),
          responseStatuses,
          errors,
        };
        process.stdout.write(JSON.stringify(state) + '\n');
        throw error;
      }
    }
    const rows = view.locator('tbody tr[data-open]');
    const save = async (tag) => {
      if (folder) await view.screenshot({ path: join(folder, name + '-' + tag + '.png') });
    };
    const download = async () => {
      const pending = page.waitForEvent('download');
      await button('Export full report').click();
      const file = await pending;
      assert.match(file.suggestedFilename(), /^debt-report-\d{4}-\d{2}-\d{2}\.json$/);
      return JSON.parse(await readFile(await file.path(), 'utf8'));
    };
    await page.goto(origin + '/sign-in');
    await page.getByLabel('Username or email address').fill(bd ? 'bd-admin' : 'administrator');
    await page
      .getByLabel('Password', { exact: true })
      .fill(bd ? process.env.BD_PREVIEW_PASSWORD : password);
    await button('Sign in').click();
    await page.waitForURL(/\/workspace\/[^/]+\/[^/]+/, { waitUntil: 'commit', timeout: 60000 });
    if (bd) {
      await button('Company records').or(button('UI walkthrough')).waitFor();
      if (await button('Company records').isVisible()) await button('Company records').click();
      await button('UI walkthrough').waitFor();
      await page.waitForURL(/\/workspace\/019b4a00-.*4868$/);
    }
    await page.getByRole('navigation', { name: 'Accounting navigation' }).waitFor();
    const root = new URL(page.url()).pathname;
    await checkDashboard({ expect, page, origin, root, name, folder, button });
    const url = origin + root + '/ticket-dashboard' + dates;
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await waitForControls();
    await expect(view).toContainText('26 Dec 2026');
    await expect(view).toContainText(bd ? 'BDT' : 'MYR');
    await save('desktop');
    const real = await download();
    assert.equal(real.currency, bd ? 'BDT' : 'MYR');
    assert.equal(real.asOf, '2026-12-26');
    assert.equal(real.companyId, root.split('/')[3]);
    assert(real.accounts.length > 0, 'Expected configured control accounts');
    await expect(rows).toHaveCount(Math.min(10, real.accounts.length));
    const statements = [];
    for (const [i, account] of real.accounts.slice(0, 10).entries()) {
      const row = rows.nth(i);
      await expect(row).toContainText(account.code);
      const href = new URL(await row.getByRole('link').first().getAttribute('href'), origin);
      assert.equal(href.pathname, root + '/general-statement');
      assert.equal(href.searchParams.get('accountId'), account.id);
      assert.equal(href.searchParams.get('from'), real.from);
      assert.equal(href.searchParams.get('to'), real.asOf);
      statements.push(href.href);
      await expect(row.getByRole('link').last()).toHaveText(display(account.closing));
      if (account.ticket !== null)
        await expect(row.locator('td').nth(2)).toHaveText(display(account.ticket));
      if (account.difference !== null)
        await expect(row.locator('td').nth(3)).toHaveText(display(account.difference));
    }
    await button('How reconciliation works').click();
    await expect(page.getByRole('dialog', { name: 'How reconciliation works' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'How reconciliation works' })).toBeHidden();
    await button('View ageing for customer receivables').click();
    await expect(
      view.getByRole('region', { name: 'Customer receivables ageing' }).locator('dd'),
    ).toHaveCount(6);
    await button('View ageing for supplier payables').click();
    await expect(view.getByRole('region', { name: 'Supplier payables ageing' })).toContainText(
      'Unknown due date',
    );
    await rows.first().getByRole('button').click();
    await expect(view.getByText('Opening balance', { exact: true })).toBeVisible();
    await save('expanded');
    await rows.first().getByRole('link').last().click();
    await page.waitForURL(/\/general-statement\?/);
    assert.equal(new URL(page.url()).searchParams.get('accountId'), real.accounts[0].id);
    await page
      .getByRole('heading', { name: /general statement|general ledger/i })
      .first()
      .waitFor();
    for (const [i, href] of statements.entries()) {
      if (i > 0) await page.goto(href, { waitUntil: 'domcontentloaded' });
      const account = real.accounts[i];
      // General Statement is debit-positive. The control report presents
      // supplier opening and closing balances on a credit-positive basis.
      const flip = account.side === 'payable';
      const totals = page.locator('.account-summary dd');
      await totals.first().waitFor();
      await expect(totals).toHaveText([
        display(account.opening, flip),
        display(account.debit),
        display(account.credit),
        display(account.closing, flip),
      ]);
    }
    process.stdout.write(
      name + ' ' + statements.length + ' control rows agree with General Statement\n',
    );
    process.stdout.write(
      name + ' signed in, dated ledger, account link, ageing, full report and help passed\n',
    );

    const blank = {
      opening: '0',
      debit: '0',
      credit: '0',
      closing: '0',
      ticket: '0',
      ticketDifference: '0',
      otherSupported: '0',
      matched: true,
      difference: '0',
      unsupported: [],
      status: 'active',
      side: 'receivable',
      valuation: false,
    };
    const accounts = Array.from({ length: 12 }, (_, i) => ({
      ...blank,
      id: 'qa-' + i,
      name: 'Test control ' + i,
      code: String(1200 + i),
    }));
    Object.assign(accounts[0], { name: 'Direct customer control', debit: '6440', credit: '6440' });
    Object.assign(accounts[1], {
      name: 'B2B agent control',
      closing: '5205',
      debit: '5205',
      ticket: '5205',
    });
    Object.assign(accounts[2], {
      name: 'Supplier control',
      side: 'payable',
      credit: '5205',
      closing: '5205',
      ticket: '5205',
    });
    const coverage = {
      configured: true,
      numerical: 'matched',
      book: '5205',
      ticket: '5205',
      difference: '0',
      catalogueOpening: 'unverified',
      sourceCoverage: 'ticket_only',
      ageing: {
        notDue: '0',
        dueToday: '1000',
        days1To30: '3200',
        days31To60: '805',
        over60: '200',
        unknown: '0',
      },
    };
    const mock = {
      ...real,
      inclusion: 'Sample management measures',
      debtAccounts: accounts,
      configured: true,
      complete: true,
      missing: [],
      cashAccounts: [
        { method: 'cash', code: 'C1', name: 'Desk', balance: '120.50' },
        { method: 'bank', code: 'B1', name: 'Operating', balance: '900' },
        { method: 'bank', code: 'B2', name: 'Reserve', balance: '99.50' },
      ].map((row) => ({ ...row, id: row.code, active: true, mapped: true })),
      customerReceivables: '5205',
      outstandingPayables: '5205',
      debtCoverage: { receivable: { ...coverage }, payable: { ...coverage } },
      cashBankBalance: '1120',
      totalBalance: '6325',
      netAfterPayables: '1120',
      sales: { count: 0, amount: '0' },
      collections: { count: 0, amount: '0' },
      receivables: [],
      payables: [],
      due: [],
    };
    let version = 0;
    let denyExport = false;
    await page.route(origin + '/**', async (route) => {
      const req = route.request();
      const action = bd && req.headers()['next-action'] && req.postData();
      const packet =
        action && action.startsWith('[')
          ? JSON.parse(action).find((x) => x?.path === reportPath || x?.path === approvalPath)
          : undefined;
      const path = packet?.path ?? new URL(req.url()).pathname.split('/api/erp/')[1];
      if (path !== reportPath && path !== approvalPath) return route.fallback();
      assert.equal(packet?.method ?? req.method(), 'GET');
      const data =
        path === approvalPath
          ? { active: true, items: [{ needsDecision: true }, { needsDecision: false }] }
          : {
              ...mock,
              version: 'sample-' + version,
              ...(denyExport ? { debtAccounts: null } : {}),
            };
      return bd
        ? route.fulfill({
            status: 200,
            contentType: 'text/x-component',
            body: '0:{"a":"$@1","f":"","i":false}\n1:' + JSON.stringify({ ok: true, data }) + '\n',
          })
        : route.fulfill({ json: data });
    });
    async function load() {
      version++;
      if (version === 1) {
        await page.goto(url, { waitUntil: 'domcontentloaded' });
      } else {
        // Exercise the same refresh path as staff without reloading the workspace and session.
        const previous = await view.elementHandle();
        await button('Refresh dashboard').click();
        await page.waitForFunction((node) => !node.isConnected, previous);
        await previous.dispose();
      }
      await waitForControls();
    }
    await load();
    await expect(page.getByRole('link', { name: '1 payment approval waiting' })).toBeVisible();
    const finance = page.locator('[data-area="finance"]');
    await expect(finance.getByTestId('ticket-cash')).toHaveText('1,120.00');
    await expect(finance.getByTestId('ticket-total')).toHaveText('6,325.00');
    const drawers = finance.locator('details').filter({ hasText: 'Cash drawers' });
    const banks = finance.locator('details').filter({ hasText: 'Bank accounts' });
    await drawers.locator('summary').click();
    await banks.locator('summary').click();
    await expect(drawers).toContainText('120.50');
    await expect(banks).toContainText('900.00');
    await expect(banks).toContainText('99.50');
    await expect(finance.getByText('999.50', { exact: true })).toBeVisible();
    await finance.getByRole('button', { name: 'After Payables' }).click();
    await expect(finance.getByTestId('ticket-total')).toHaveText('1,120.00');
    await expect(rows).toHaveCount(10);
    await button('Next accounts').click();
    await expect(rows).toHaveCount(2);
    await expect(view).toContainText('Page 2 of 2');
    await button('Previous accounts').click();
    await view.getByLabel('Hide zero balances').check();
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText('Direct customer control');
    await view.getByRole('button', { name: /Differences only/ }).click();
    await expect(view).toContainText('No differences in classified accounts');
    const full = await download();
    assert.deepEqual(full.accounts, accounts);
    assert.deepEqual(full.coverage, mock.debtCoverage);
    await button('Reset filters').click();
    await expect(rows).toHaveCount(10);
    for (const [i, value] of [
      [4, '123.45'],
      [10, '-123.45'],
    ]) {
      Object.assign(accounts[i], {
        matched: false,
        closing: value,
        difference: value,
        unsupported: [{ source: 'Test ledger', documentType: 'Adjustment', balance: value }],
      });
    }
    mock.debtCoverage.receivable.numerical = 'difference';
    await load();
    await expect(page.getByRole('link', { name: /Overdue collections/ })).toHaveText(/4,205.00/);
    await button('Collapse Control Reconciliation').click();
    await button('Control reconciliation difference').click();
    await expect(view).toBeVisible();
    await expect(view).toContainText('246.90');
    await view.getByRole('button', { name: /Differences only/ }).click();
    await expect(rows).toHaveCount(2);
    await rows.first().getByRole('button').click();
    await expect(view).toContainText('Test ledger · Adjustment');
    await save('differences');
    for (const width of [1250, 820, 390]) {
      await page.setViewportSize({ width, height: 890 });
      const clipped = await view.evaluate(
        (el) =>
          el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 2,
      );
      assert(!clipped, name + ' reconciliation overflows at ' + width);
      if (width === 390) {
        const table = view.getByRole('region', { name: 'Trade debt accounts' });
        assert(
          await table.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          'Account rows require horizontal scroll',
        );
        await page.setViewportSize({ width, height: 1900 });
        await view.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await save('mobile');
      }
    }
    await page.setViewportSize({ width: 1600, height: 990 });
    Object.assign(accounts[6], {
      side: 'conflict',
      matched: false,
      ticket: null,
      difference: null,
      ticketDifference: null,
      otherSupported: null,
    });
    mock.debtCoverage.payable = {
      ...coverage,
      numerical: 'classification_conflict',
      book: null,
      difference: null,
    };
    await load();
    await view.getByRole('button', { name: /Unclassified/ }).click();
    await expect(rows).toHaveCount(1);
    await expect(view).toContainText('Classification conflict');
    await expect(view).not.toContainText('246.90');
    await rows.first().getByRole('button').click();
    await expect(view).toContainText('excluded from both totals');
    mock.debtAccounts = null;
    const limited = { ...coverage, numerical: 'unavailable', book: null, difference: null };
    mock.debtCoverage = { receivable: limited, payable: limited };
    await load();
    await expect(view).toContainText('Ledger reconciliation is restricted');
    await expect(view.getByRole('table')).toHaveCount(0);
    await expect(button('Export full report')).toHaveCount(0);
    mock.debtAccounts = [];
    mock.debtCoverage = { receivable: { ...limited, configured: false }, payable: limited };
    await load();
    await expect(view).toContainText('No control accounts');
    await expect(view).toContainText('Incomplete ticket controls');
    denyExport = true;
    await button('Export full report').click();
    await expect(view).toContainText('Ledger reconciliation is restricted');
    assert.deepEqual(errors, []);
    process.stdout.write(
      name +
        ' paging, movement, hidden rows, full filtered export, evidence, responsive widths, conflicts and restricted ledger passed\n',
    );
    await page.close();
  }
} finally {
  await browser.close();
}
