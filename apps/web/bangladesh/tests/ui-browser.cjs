const { chromium } = require('@playwright/test');
const assert = require('node:assert/strict');
const path = require('node:path');
module.exports = async function test() {
  const base = 'http://localhost:4868';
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
    for (const method of ['GET', 'POST', 'PATCH', 'PUT', 'DELETE']) {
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
    await page.waitForURL(/\/workspace\/[^/]+\/[^/]+/);
    await page.waitForTimeout(800);
    const root = page.url();
    await screenshot('dashboard');
    const routes = await page.locator('aside nav a').evaluateAll((list) => list.map((a) => a.href));
    log('Workspace navigation links: ' + routes.length);
    if (routes.length < 65) throw Error('Workspace missing');
    const check = async (
      url,
      navigate = (url) => page.goto(url, { waitUntil: 'domcontentloaded' }),
    ) => {
      label = url.replace(root, '') || '/';
      await navigate(url);
      await page.waitForTimeout(300);
      const text = await page
        .locator('main')
        .first()
        .innerText({ timeout: 1000 })
        .catch(() => 'Missing page');
      if (/Opening page|Loading|Loading…/.test(text)) await page.waitForTimeout(600);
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
    await page.waitForURL(
      /\/workspace\/019b4a00-0faa-7000-8000-000000004868\/019b4a00-0faa-7000-8001-000000004868$/,
    );
    const connected = page.url();
    await page.getByText('BD records · posting off', { exact: true }).waitFor();
    await button('Ticket Summary').waitFor();
    await button('Ticket Summary').click();
    await page.getByRole('dialog').getByText('0 tickets issued', { exact: true }).waitFor();
    await screenshot('records-dashboard');
    await button('Close').click();
    await button('Due List').click();
    await page.getByRole('group', { name: 'Due List view' }).waitFor();
    await button('Close').click();
    const navigateRecords = async (url) => {
      const target = page.locator('aside nav a[href="' + new URL(url).pathname + '"]');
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
      if (!url.includes('/master-entry/') && url !== connected && url !== connected + '/ticketing')
        await check(url, navigateRecords);
    }
    await button('UI walkthrough').click();
    await page.waitForURL(root);
    await button('Company records').waitFor();
    assert.deepEqual(errors, []);
    log('Verified separate company records, dashboard, receipt register and directory screens.');
    await check(root + '/settings');
    await page.getByText('Bangladesh Tax & VAT', { exact: true }).waitFor();
    await link('Tax & VAT worksheets').click();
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
    await page.goto(root + '/settings');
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
    await page.waitForURL(root);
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
