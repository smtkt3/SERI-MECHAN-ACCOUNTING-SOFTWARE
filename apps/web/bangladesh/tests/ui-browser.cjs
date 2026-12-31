const { chromium } = require('@playwright/test');
const assert = require('node:assert/strict');
const path = require('node:path');
module.exports = async function test({ payrollOnly = false } = {}) {
  const base = payrollOnly ? 'http://127.0.0.1:4868' : 'http://localhost:4868';
  const connected =
    base + '/workspace/019b4a00-0faa-7000-8000-000000004868/019b4a00-0faa-7000-8001-000000004868';
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const screenshot = (name) =>
    page.screenshot({ path: path.join(process.env.BD_TEST_DIR, name + '.png'), fullPage: true });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const errors = [];
  const log = (message) => process.stdout.write(message + '\n');
  let label = 'start';
  page.on('pageerror', (e) => {
    errors.push(
      label + ' ' + e.message.slice(0, 130) + ' ' + e.stack?.split('\n')[1]?.slice(0, 180),
    );
  });
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.origin !== base || u.pathname.startsWith('/api/'))
      errors.push(label + ' unexpected request ' + u.pathname);
  });
  page.setDefaultTimeout(7500);
  page.setDefaultNavigationTimeout(15000);
  try {
    for (const method of payrollOnly ? [] : ['GET', 'POST', 'PATCH', 'PUT', 'DELETE']) {
      const blocked = await ctx.request.fetch(
        base + '/api/erp/accounting/journal-workflows/direct',
        { method },
      );
      assert.equal(blocked.status(), 403);
      assert.equal((await blocked.json()).code, 'BD_UI_TEST_ONLY');
    }
    await page.goto(base);
    await page.getByLabel('Username or email address').fill('bd-admin');
    await page.getByLabel('Password', { exact: true }).fill(process.env.HQ_ADMIN_PASSWORD);
    await button('Sign in').click();
    await page.waitForURL(connected);
    await page.getByText('BD test company', { exact: true }).waitFor();
    await button('UI walkthrough').click();
    await page.waitForURL(/\/workspace\/fefefefe-.*4868$/);
    await page.getByText('BD UI test · posting off', { exact: true }).waitFor();
    const workspaceNav = page.getByRole('navigation', { name: 'Accounting navigation' });
    const shortcut = (name) => workspaceNav.getByRole('button', { name, exact: true });
    await shortcut('Create').waitFor();
    await workspaceNav.locator('a[href*="/services/"]').first().waitFor({ state: 'attached' });
    const root = page.url();
    await screenshot('dashboard');
    const routes = await page.locator('aside nav a').evaluateAll((list) => list.map((a) => a.href));
    log('Workspace navigation links: ' + routes.length);
    for (const suffix of [
      '/approvals',
      '/bank-review',
      '/close-review',
      '/readiness',
      '/payroll',
      '/payroll/employees',
      '/payroll/settings',
      '/voucher-builder',
      '/service-reports',
      '/settings',
      '/settings/sign-in',
      '/settings/approval-rules',
      '/settings/client-demo',
      '/settings/bd-vat',
      '/settings/bsplink',
    ]) {
      assert(
        routes.some((url) => new URL(url).pathname === new URL(root).pathname + suffix),
        'Missing workspace link ' + suffix,
      );
    }
    for (const suffix of [
      '/ticketing/sabre',
      '/ticketing/developer-hub',
      '/airline-review',
      '/settings/myinvois',
    ]) {
      assert(
        !routes.some((url) => new URL(url).pathname.endsWith(suffix)),
        'Retired workspace link ' + suffix,
      );
    }
    await shortcut('Create').click();
    assert.equal(
      await workspaceNav.getByRole('link', { name: 'Create · New Receipt' }).getAttribute('href'),
      new URL(root).pathname + '/ticketing/new-sale',
    );
    await page.keyboard.press('Escape');
    await shortcut('Add to favorites · Dashboard').click();
    await shortcut('Favorites').click();
    await workspaceNav.getByRole('link', { name: 'Favorites · Dashboard' }).waitFor();
    await shortcut('Favorites').click();
    await shortcut('Remove from favorites · Dashboard').click();
    const check = async (
      url,
      navigate = (url) => page.goto(url, { waitUntil: 'domcontentloaded' }),
    ) => {
      label = url.replace(root, '') || '/';
      await navigate(url);
      await page.waitForTimeout(300);
      await page.locator('main .workspace-loading').waitFor({ state: 'hidden' });
      const text = await page
        .locator('main')
        .first()
        .innerText({ timeout: 1000 })
        .catch(() => 'Missing page');
      if (/Opening page|Loading|Loading…/.test(text)) {
        await page
          .waitForFunction(
            () => {
              const main = document.querySelector('main');
              return Boolean(main && !/Opening page|^Loading(?:…|\.\.\.)?$/m.test(main.innerText));
            },
            undefined,
            { timeout: 6000 },
          )
          .catch(() => undefined);
      }
      const main = await page
        .locator('main')
        .first()
        .innerText({ timeout: 1000 })
        .catch(() => 'Missing page');
      const alerts = await page.locator('main [role="alert"]').allInnerTexts();
      if (
        /application error|Access restricted|Request could not be completed|Service unavailable|Company records unavailable|missing page|Something went wrong|Opening page|MyInvois|Kuala Lumpur|MPERS|MFRS/i.test(
          main,
        )
      )
        errors.push('Unexpected page state: ' + label);
      if (alerts.length) log(label + ' ' + alerts.join(' ').slice(0, 125));
      if (label === '/ticketing') await screenshot('receipt');
      if (label === '/ticketing/compare') await screenshot('compare');
      if (label === '/ticketing/new-sale') await screenshot('new');
    };
    const link = (name) => page.locator('main').getByRole('link', { name, exact: true }).first();
    const field = (name) => page.getByLabel(name, { exact: true }).first();
    const fits = async () =>
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        'Page overflow at ' + label,
      );
    await page.getByText('BD UI test · posting off', { exact: true }).waitFor();
    assert(await ctx.cookies().then((c) => c.some((item) => item.name === 'erp-bd-ui-workspace')));
    const checkPayroll = async () => {
      const sidebar = page.getByRole('navigation', { name: 'Accounting navigation' });
      const payroll = sidebar
        .locator('details')
        .filter({ has: page.getByText('Payroll', { exact: true }) });
      const selectPayrollPage = (name) =>
        (name === 'Payroll Settings' ? sidebar : payroll).getByRole('link', { name, exact: true });
      const requireSelected = async (name) => {
        await selectPayrollPage(name).and(sidebar.locator('[aria-current="page"]')).waitFor();
        assert.equal(await page.getByRole('navigation', { name: 'Payroll navigation' }).count(), 0);
      };
      await check(root + '/payroll', () => payroll.locator('summary').click());
      await page.waitForURL(root + '/payroll');
      await page.getByRole('heading', { name: 'Payroll Dashboard', exact: true }).waitFor();
      await requireSelected('Payroll Dashboard');
      await page.getByRole('table').getByText('BDT 39,000.00', { exact: true }).waitFor();
      await page.getByRole('table').getByText('Awaiting approval', { exact: true }).waitFor();
      const month = page.getByLabel('Payroll month', { exact: true });
      const last = new Date((await month.inputValue()) + '-01T00:00:00Z');
      last.setUTCMonth(last.getUTCMonth() - 1);
      await month.fill(last.toISOString().slice(0, 7));
      await page.getByRole('table').getByText('Settled', { exact: true }).waitFor();
      await page.locator('.pay-summary').getByText('39,000.00', { exact: true }).waitFor();
      assert.equal(
        await page.getByRole('link', { name: 'Process payroll', exact: true }).count(),
        0,
      );
      await check(root + '/payroll/01937000-0011-7000-8000-000000000018');
      await requireSelected('Payroll Dashboard');
      await button('View payroll detail for Nusrat Rahman').click();
      await page.getByText('Commission evidence', { exact: false }).click();
      await page.getByText('Ticket refund · SAMPLE-DAC-402', { exact: true }).waitFor();
      await page.getByText('BDT -5,000.00', { exact: true }).waitFor();
      assert.equal(await button('Approve and post accrual').count(), 0);
      await check(root + '/payroll/01937000-0011-7000-8000-000000000019');
      await page.getByRole('heading', { name: 'Sample accrual breakdown', exact: true }).waitFor();
      await page.locator('.pay-payment-summary').waitFor();
      assert.deepEqual(await page.locator('.pay-payment-summary strong').allInnerTexts(), [
        'BDT 36,900.00',
        'BDT 0.00',
        'BDT 3,500.00',
        'BDT 0.00',
      ]);
      assert.equal(await button('Record payment').count(), 0);
      await button('View payroll detail for Nusrat Rahman').click();
      await button('Print payslip').waitFor();
      await page.emulateMedia({ media: 'print' });
      assert.equal(await page.locator('[data-payroll-private]').first().isVisible(), false);
      await page.emulateMedia({ media: 'screen' });
      await screenshot('payroll');
      await check(root + '/payroll/employees', () => selectPayrollPage('Employee Info').click());
      await page.waitForURL(root + '/payroll/employees');
      await requireSelected('Employee Info');
      await page.getByRole('table').getByText('Imran Hasan', { exact: true }).waitFor();
      assert.equal(await button('Add employee').count(), 0);
      await sidebar.locator('summary[aria-label="Settings"]').click();
      await check(root + '/payroll/settings', () => selectPayrollPage('Payroll Settings').click());
      await page.waitForURL(root + '/payroll/settings');
      await requireSelected('Payroll Settings');
      await page
        .getByRole('table')
        .getByText('Employment tax withholding', { exact: true })
        .waitFor();
      await page.getByRole('table').getByText('Gratuity', { exact: true }).waitFor();
      assert.equal(await button('Save policy draft').count(), 0);
      await shortcut('Recent').click();
      await workspaceNav.getByRole('link', { name: 'Recent · Employee Info' }).waitFor();
      await shortcut('Recent').click();
      await check(root + '/payroll/settings');
      await requireSelected('Payroll Settings');
      log(
        'Verified Payroll navigation and settings, BDT payroll states, commission refunds, payslip printing and read-only controls.',
      );
    };
    await checkPayroll();
    if (payrollOnly) {
      assert.deepEqual(errors, []);
      return;
    }
    await check(root + '/voucher-builder');
    await link('Visa Processing').click();
    await button('Create voucher type').waitFor();
    assert(await button('Create voucher type').isDisabled());
    const visa = page.locator('aside nav a').filter({ hasText: /^Visa Processing$/ });
    const path = await visa.getAttribute('href');
    assert(path && path.includes('/services/'));
    await check(new URL(path, root).href);
    await link('New invoice').click();
    await button('Submit for approval').waitFor();
    assert(await button('Save draft').isDisabled());
    assert(await button('Submit for approval').isDisabled());
    await page.getByText('New invoice · BDT', { exact: true }).waitFor();
    await fits();
    await check(root + '/service-reports');
    await page.locator('table').getByText('Visa Processing', { exact: true }).waitFor();
    log(
      'Verified the service builder, dynamic Visa Processing link, BDT invoice, report and disabled writes.',
    );
    await page.goto(root);
    await button('Company records').waitFor();
    page.on('response', async (res) => {
      if (!res.request().headers()['next-action']) return;
      const op = res
        .request()
        .postData()
        ?.match(/"path":"([a-z/-]+)"/)?.[1];
      if (!op) return;
      const code = (await res.text().catch(() => '')).match(
        /"ok":false,"status":(\d+),"code":"([A-Z_]+)"/,
      );
      if (code) errors.push(op + ' ' + code[1] + ' ' + code[2]);
    });
    await button('Company records').click();
    await page.waitForURL(connected);
    await page.getByText('BD test company', { exact: true }).waitFor();
    if (process.env.ERP_BD_PAYROLL_TEST === '1') {
      const sidebar = page.getByRole('navigation', { name: 'Accounting navigation' });
      await sidebar.getByText('Payroll', { exact: true }).click();
      await page.waitForURL(connected + '/payroll');
      await sidebar.getByRole('link', { name: 'Process Payroll', exact: true }).waitFor();
      await sidebar.getByRole('link', { name: 'Employee Info', exact: true }).click();
      await button('Add employee').waitFor();
      await sidebar.locator('summary[aria-label="Settings"]').click();
      await sidebar.getByRole('link', { name: 'Payroll Settings', exact: true }).click();
      await button('Save policy draft').waitFor();
      const accounts = await page.locator('main select option').allTextContents();
      assert(accounts.some((option) => option.includes('Test payroll bank')));
      assert(accounts.some((option) => option.includes('Test salaries payable')));
      for (const [label, option] of [
        ['Salary expense', '7101 · Test salary expense'],
        ['Commission expense', '7102 · Test commission expense'],
        ['Employer contribution expense', '7103 · Test employer contribution expense'],
        ['Salary payable', '2198 · Test salaries payable'],
        ['Settlement bank', '1110 · Test payroll bank'],
      ]) {
        await page
          .locator('main label')
          .filter({ has: page.getByText(label, { exact: true }) })
          .locator('select')
          .selectOption({ label: option });
      }
      await button('Add statutory group').click();
      await page.getByLabel('Group name', { exact: true }).fill('Browser test group');
      const rules = page.locator('main fieldset details');
      assert.equal(await rules.count(), 3);
      for (const rule of await rules.all()) {
        await rule
          .locator('label')
          .filter({ has: page.getByText('Calculation method', { exact: true }) })
          .locator('select')
          .selectOption('excluded');
        await rule
          .getByLabel('Exclusion reason', { exact: true })
          .fill('Unsubmitted browser verification fixture');
      }
      // Never submit a valid policy to the installed company. In password-only
      // mode a click commits immediately. Disposable API tests exercise saving.
      assert(await button('Save policy draft').isEnabled());
      await page.reload();
      await check(connected + '/payroll/new');
      await page.getByText('Approve a payroll policy for this month', { exact: true }).waitFor();
      assert.deepEqual(errors, []);
      log('Verified the installed Bangladesh payroll forms and BDT test account mappings.');
      return;
    }
    await button('Ticket Summary').waitFor();
    await button('Ticket Summary').click();
    await page.getByRole('dialog').getByText('0 tickets issued', { exact: true }).waitFor();
    await screenshot('records-dashboard');
    await button('Close').click();
    await button('Due List').click();
    await page.getByRole('group', { name: 'Due List view' }).waitFor();
    await button('Close').click();
    await check(connected + '/cash-flow');
    await page.getByText(/Test working paper · Bangladesh reporting policy/).waitFor();
    await check(connected + '/settings/bd-vat');
    await page.getByRole('navigation', { name: 'Tax worksheets' }).waitFor();
    await workspaceNav.locator('a[aria-current="page"][href$="/settings/bd-vat"]').waitFor();
    await workspaceNav.locator('a[href$="/settings/sign-in"]').click();
    await page.waitForURL(connected + '/settings/sign-in');
    await page.locator('#sign-in').waitFor();
    assert.equal(await page.getByRole('navigation', { name: 'Tax worksheets' }).count(), 0);
    await page.goto(connected + '/settings#myinvois');
    await page.waitForURL(connected + '/settings/bd-vat');
    await page.getByRole('navigation', { name: 'Tax worksheets' }).waitFor();
    await page.goto(connected);
    await button('UI walkthrough').waitFor();
    const navigateRecords = async (url) => {
      const { pathname, hash } = new URL(url);
      const selector = 'aside nav a[href="' + pathname + hash + '"]';
      const target = page.locator(
        hash ? selector + ', aside nav a[href="' + hash + '"]' : selector,
      );
      const group = target.locator('xpath=ancestor::details[1]');
      if ((await group.count()) && !(await group.evaluate((element) => element.open))) {
        await group.locator('summary').click();
      }
      await target.click();
      await page.waitForURL(url);
    };
    for (const path of [
      '/ticketing',
      '/master-entry/agent',
      '/master-entry/carrier',
      '/master-entry/customer',
      '/master-entry/hotel',
      '/master-entry/sector',
      '/master-entry/route',
      '/master-entry/source',
    ]) {
      label = 'company records ' + path;
      await navigateRecords(connected + path);
      await page.locator('main h1').first().waitFor();
      await page
        .locator('main table')
        .or(page.getByText('No matching records.', { exact: true }))
        .first()
        .waitFor();
      await page.waitForTimeout(500);
      if (
        /Access restricted|Request could not be completed|Service unavailable|Something went wrong|\bMYR\b/.test(
          await page.locator('main').innerText(),
        )
      )
        errors.push('Unexpected page state: ' + label);
    }
    for (const url of await page
      .locator('aside nav a')
      .evaluateAll((links) => links.map((a) => a.href))) {
      if (
        !url.includes('/master-entry/') &&
        url !== connected &&
        url !== connected + '/ticketing'
      ) {
        // Each company page loads multiple scoped resources. Pace the full admin
        // sweep within the installed API request budget, including prefetches.
        await page.waitForTimeout(1800);
        await check(url, navigateRecords);
      }
    }
    await button('UI walkthrough').click();
    await page.waitForURL(root);
    await button('Company records').waitFor();
    assert.deepEqual(errors, []);
    log('Verified separate company records, dashboard, receipt register and directory screens.');
    await check(root + '/settings');
    const overview = page.locator('main #settings-overview');
    await overview.locator('a[href$="/settings/approval-rules"]').click();
    await page.waitForURL(root + '/settings/approval-rules');
    await page.getByRole('heading', { name: 'Approval Rules', exact: true }).first().waitFor();
    assert.equal(await page.locator('main #sign-in, main #bsplink, main .bd-vat').count(), 0);
    await check(root + '/approvals');
    await page.getByRole('heading', { name: 'Notification inbox', exact: true }).first().waitFor();
    await check(root + '/settings');
    await overview.locator('a[href$="/settings/bd-vat"]').click();
    await page.getByRole('heading', { name: 'Bangladesh Tax & VAT' }).waitFor();
    const sheets = page.getByRole('navigation', { name: 'Tax worksheets' }).getByRole('button');
    await page.waitForURL(root + '/settings/bd-vat');
    await sheets.first().waitFor();
    assert.equal(await sheets.count(), 8);
    for (const sheet of await sheets.all()) {
      await sheet.click();
      await page.locator('main form').waitFor();
      await fits();
    }
    await screenshot('vat');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits();
    await screenshot('mobile-vat');
    await page.setViewportSize({ width: 1440, height: 900 });
    await check(root + '/exceptions');
    await check(root + '/ticketing');
    await field('Search by').selectOption('ticket');
    await page.locator('input[name=ticket]:visible').fill('9971234567890');
    await button('List Details View').click();
    await page.getByText('Ticket details', { exact: true }).first().waitFor();
    await button('List View').click();
    await page.getByText('Sale receipts', { exact: true }).first().waitFor();
    await button('More filters').click();
    await screenshot('receipt-search');
    await button('More filters').click();
    await link('New Receipt').click();
    await field('Ticket number 1').waitFor();
    const selectChoice = async (name, option) => {
      await page.getByRole('combobox', { name, exact: true }).click();
      await page.getByRole('option', { name: option }).first().click();
    };
    await selectChoice('Source', /Test source/);
    await selectChoice('Billed customer', /Test agent/);
    await selectChoice('Route', /DAC\/CGP/);
    assert.equal(await field('Sector').inputValue(), 'DAC/CGP');
    assert.match(await page.getByRole('combobox', { name: 'Default carrier' }).inputValue(), /BG/);
    await field('Ticket number 1').fill('9971234567890');
    await field('Supplier cost 1').fill('7500.25');
    await field('Selling amount 1').fill('8950.25');
    await button('Add ticket').click();
    await field('Ticket number 2').waitFor();
    await button('Print ticket 2').waitFor();
    await button('Remove ticket 2').click();
    await button('Submit').waitFor();
    await fits();
    await screenshot('new');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits();
    await screenshot('mobile-receipt');
    await page.setViewportSize({ width: 1440, height: 900 });
    page.on('dialog', (d) => d.accept());
    await check(root + '/ticketing/new-receipt');
    await screenshot('receipt-voucher');
    await button('Save & Post').waitFor();
    await selectChoice('Billed customer', /Test agent/);
    await selectChoice('Receiving account 1', /Test cash/);
    await field('Payment amount 1').fill('150.25');
    const more = page.locator('details.compact-voucher-options');
    if (!(await more.evaluate((element) => element.open))) await more.locator('summary').click();
    await button('Add payment').click();
    await field('Payment method 2').selectOption('bank');
    await selectChoice('Receiving account 2', /Test bank/);
    await field('Payment amount 2').fill('250.50');
    await fits();
    await screenshot('split-payment');
    assert.equal(await page.locator('main [role="alert"]').count(), 0);
    await check(root + '/ticketing/refund');
    await link('New Refund').click();
    await page.getByRole('heading', { name: 'New Refund' }).waitFor();
    await screenshot('refund');
    await fits();
    for (const refund of [false, true]) {
      await check(root + '/ticketing/' + (refund ? 'refund-compare' : 'compare'));
      await button(refund ? 'Load refund tickets' : 'Load posted tickets').click();
      await page
        .getByText(/0 (posted|refund) tickets loaded/)
        .first()
        .waitFor();
      await field('Paste rows').check();
      await field('Ticket rows').fill(
        'Ticket Number,' +
          (refund ? 'Supplier Refund Amount' : 'Cost Price') +
          '\n9971234567890,500.01',
      );
      await button('Load pasted rows').click();
      await button('Compare tickets').click();
      await page.locator('[data-status="source-only"]').first().waitFor();
      if (refund) {
        await button('DB to Source').click();
        await button('Source to DB').click();
      } else assert.equal(await button('DB to Source').count(), 0);
      await screenshot(refund ? 'refund-compare' : 'compare');
      await button('Reset data').click();
      assert.equal(await page.locator('.compare-result').count(), 0);
    }
    log('Receipt register, ticket rows, direct voucher, refund and both comparisons tested.');
    const urls = [...new Set(routes)];
    for (const u of [
      ...urls,
      root + '/ticketing/new-sale',
      root + '/payment-vouchers/supplier',
      root + '/payment-vouchers/supplier-new',
      root + '/ticketing/receipt-vouchers',
      root + '/journals/new',
      root + '/payment-vouchers/new',
      root + '/receive-vouchers/new',
      root + '/contra-vouchers/new',
      base + '/bd-vat',
    ])
      await check(u);
    log('Checked all navigation targets and additional create and voucher views.');
    await page.goto(root + '/settings/client-demo');
    await button('Open demo dashboard').click();
    await page.waitForURL(/client-demo/);
    await page.getByText('Read-only client demo').waitFor();
    for (const view of [
      'Ticket Summary',
      'Split payments',
      'Refunds',
      'Due List',
      'Sales overview',
    ])
      await button(view).click();
    assert.doesNotMatch(await page.locator('main').innerText(), /\bMYR\b|\bRM\b/);
    await button('End walkthrough').click();
    await page.waitForURL(/sign-in/);
    await page.goto(root);
    await page.waitForURL(/sign-in/);
    await page.getByLabel('Username or email address').fill('bd-admin');
    await page.getByLabel('Password', { exact: true }).fill(process.env.HQ_ADMIN_PASSWORD);
    await button('Sign in').click();
    await page.waitForURL(connected);
    await button('UI walkthrough').waitFor();
    await button('Sign out').click();
    await page.waitForURL(/sign-in/);
    assert.deepEqual(errors, []);
  } catch (e) {
    log(JSON.stringify(errors.slice(0, 40)));
    await screenshot('failure');
    throw e;
  } finally {
    await browser.close();
  }
};
