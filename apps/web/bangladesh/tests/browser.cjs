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
  const wait = async (title) => {
    await page.getByRole('heading', { name: title, exact: true }).first().waitFor();
    assert.equal(await page.locator('main [role="alert"]').count(), 0, 'Page error: ' + title);
    assert(
      !/MyInvois|MYR|Kuala Lumpur|Malaysian|\bRM\b/.test(await page.locator('body').innerText()),
    );
  };
  const fit = async () =>
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      'Overflow on page',
    );
  const errors = [];
  page.on('request', (req) => {
    if (new URL(req.url()).origin !== base) errors.push('Unexpected cross-origin browser request');
  });
  page.on('pageerror', (err) => errors.push(err.name));
  page.setDefaultTimeout(10000);
  try {
    await page.goto(base);
    await wait('Sign in');
    await screenshot('login');
    await page.getByLabel('Password', { exact: true }).fill(process.env.HQ_ADMIN_PASSWORD);
    await button('Sign in').click();
    await wait('Dashboard');
    await page.getByRole('heading', { name: 'Ticket sales', exact: true }).waitFor();
    await fit();
    await screenshot('dashboard');
    for (const name of ['Monthly', 'Yearly', 'Weekly']) {
      await button(name).click();
      assert.equal(await button(name).getAttribute('aria-pressed'), 'true');
    }
    for (const [name, item] of Object.entries({
      'Ticket summary': '',
      'Due list': '',
      Agents: 'agent',
      Customers: 'customer',
      Airlines: 'airline',
      Sectors: 'sector',
      Routes: 'route',
      Hotels: 'hotel',
    })) {
      if (name === 'Agents')
        await page.locator('nav summary').filter({ hasText: 'Master Entry' }).click();
      await page.locator('nav').getByRole('link', { name, exact: true }).click();
      await wait(name);
      await fit();
      if (item) {
        await button('Add ' + item).click();
        await page.getByRole('dialog').waitFor();
        await button('Verify to save').waitFor();
        await button('Cancel').click();
      } else if (name === 'Due list') {
        await page.getByRole('link', { name: 'Payables' }).click();
        await wait('Due list');
        await page.getByText('Ticket payables', { exact: false }).waitFor();
      }
      process.stdout.write(name + ' passed.\n');
    }
    if (process.env.BD_TEST_PROFILE === 'rehearsal') {
      // Each UI action rechecks membership and company permissions. Keep the
      // automated write suite in its own rate window without relaxing API limits.
      process.stdout.write(
        'Allowing the read suite rate window to close before directory tests.\n',
      );
      await new Promise((resolve) => setTimeout(resolve, 61000));
      await require('./directory.cjs')(page);
    }
    const access = async (title) => {
      await page.keyboard.press('Control+k');
      const find = page.getByLabel('Search workspace');
      await find.fill(title);
      await page
        .getByRole('dialog')
        .getByRole('link', { name: title, exact: false })
        .first()
        .click();
      await wait(title);
      await fit();
    };
    const field = (name) => page.getByLabel(name, { exact: true }).filter({ visible: true });
    const fill = async (values) => {
      for (const [name, value] of Object.entries(values)) await field(name).fill(value);
    };
    const preview = async (action = 'Save') => {
      await button(action).click();
      await page
        .getByText(action === 'Submit' ? 'Receipt submitted in this tab' : 'Saved in this tab')
        .waitFor();
    };
    const openReceipt = async () => page.getByRole('button', { name: /^BD-/ }).first().click();
    const compare = async (refund) => {
      await access(refund ? 'Refund Compare' : 'Compare');
      await button(refund ? 'Load refund tickets' : 'Load tickets').click();
      await page
        .getByRole('table', { name: 'Database tickets' })
        .getByText('9971234567890')
        .waitFor();
      const rows = refund
        ? 'Ticket Number,Supplier Refund Amount\n9971234567890,100'
        : 'Ticket Number,Cost Price\n9971234567890,7900.02\n9971234567000,350';
      if (refund) {
        await page
          .locator('input[type=file]')
          .setInputFiles({ name: 'supplier.csv', mimeType: 'text/csv', buffer: Buffer.from(rows) });
        await button('Import source').click();
      } else {
        await field('Paste rows').check();
        await field('Ticket rows').fill(rows);
        await button('Load pasted rows').click();
      }
      await button('Compare tickets').click();
      await page
        .locator('.compare-result[data-status="' + (refund ? 'cost-difference' : 'matched') + '"]')
        .waitFor();
      if (refund) {
        await button('DB to Source').click();
        await button('Source to DB').click();
        await button('Compare tickets').click();
      } else await page.locator('.compare-result[data-status="source-only"]').waitFor();
      await fit();
      await screenshot(refund ? 'refund-compare' : 'compare');
      await button('Reset data').click();
      assert.equal(await page.locator('.compare-result').count(), 0);
    };
    const requests = [];
    const monitor = (req) => {
      if (req.method() !== 'GET') requests.push(req.method());
    };
    page.on('request', monitor);
    await access('Receipt');
    await field('Search by').waitFor();
    await button('List View').waitFor();
    await button('List Details View').waitFor();
    await screenshot('receipt-list');
    await button('New Receipt').click();
    await field('Walk-in customer').check();
    await fill({
      'Travel date': '2027-04-10',
      Source: 'Test',
      Route: 'DAC-CXB',
      'Ticket no. 1': '9971234567890',
      'Cost price 1': '7900.02',
      'Sell price 1': '8950.25',
    });
    await button('Add ticket').click();
    await fill({
      'Ticket no. 2': '9971234567891',
      'Cost price 2': '2000.10',
      'Sell price 2': '3100.75',
    });
    assert.equal(await field('Net total').inputValue(), '৳12,051.00');
    const verifyRail = async () => {
      const columns = await page
        .locator('.bdRail .bdGrid')
        .first()
        .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
      assert.equal(columns, 2, 'The route calculator must stay in two columns');
      const visible = await page.locator('.bdEditor').evaluate((form) => {
        const footer = form.querySelector('.bdActions').getBoundingClientRect();
        return [...form.querySelectorAll('input, select')].every((control) => {
          const box = control.getBoundingClientRect();
          return (
            box.bottom <= footer.top ||
            box.top >= footer.bottom ||
            box.left >= footer.right ||
            box.right <= footer.left
          );
        });
      });
      assert(visible, 'Action buttons should not cover entry fields');
      await fit();
    };
    await verifyRail();
    await screenshot('receipt');
    for (const width of [1920, 1280, 1024, 768]) {
      await page.setViewportSize({ width, height: 900 });
      await verifyRail();
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    await preview('Submit');
    await field('Search by').selectOption('ticket');
    await page.locator('input[name=ticket]:visible').fill('9971234567890');
    await button('List Details View').click();
    assert.equal(await page.locator('.sale-register-table tbody tr').count(), 2);
    await button('More filters').click();
    await field('Filter by Source').check();
    await page.locator('input[name=source]:visible').fill('Test');
    await button('List View').click();
    await button('View options').click();
    await button('Pin receipt number').click();
    await button('Save current view').click();
    await button('Reset filters').click();
    await button('View options').click();
    await button('Load saved view').click();
    await button('Print').click();
    await button('List Details Print · all matches').waitFor();
    await screenshot('receipt-search');
    await openReceipt();
    await button('Delete ticket 2').click();
    assert.equal(await field('Net total').inputValue(), '৳8,950.25');
    await preview('Submit');
    await compare(false);
    await access('Receipt');
    await openReceipt();
    await page.getByRole('link', { name: 'Split payment', exact: true }).click();
    await wait('Receipt Voucher');
    assert.equal(await field('Net total').inputValue(), '8950.25');
    await fill({
      Paid: '0',
      'Receive account 1': 'Till',
      'Amount 1': '2000',
    });
    await button('Add payment').click();
    await field('Method 2').selectOption('Bank transfer');
    await fill({ 'Receive account 2': 'Test bank', 'Amount 2': '6950.25' });
    await page.locator('.bdTotals').getByText('৳0.00').waitFor();
    await button('Save & Post').click();
    await page.getByRole('dialog', { name: 'Posting preview' }).waitFor();
    assert(await button('Post to ledger').isDisabled());
    await button('Back to edit').click();
    await preview('Save draft');
    await access('Refund');
    await field('Find refund').waitFor();
    await button('New Refund').click();
    await field('Ticket no.').fill('9971234567890');
    assert.equal(await field('Sell price').inputValue(), '8950.25');
    await fill({
      'Supplier refund amount': '110',
      'Ticket no.': '9971234567890',
      Party: 'Test',
      'Sell price': '200',
      Paid: '160',
      'Airline penalty': '15',
      'Agency fee': '5',
      Reason: 'Preview',
    });
    await field('Refund type').selectOption('Partial');
    await field('Refund value').fill('100');
    await field('Penalty paid by').selectOption('Customer');
    assert.equal(
      await page.locator('.bdTotals div').filter({ hasText: 'Payout' }).locator('b').innerText(),
      '৳40.00',
    );
    await field('Refund type').selectOption('Full');
    await field('Penalty paid by').selectOption('Agency');
    assert.equal(
      await page.locator('.bdTotals div').filter({ hasText: 'Payout' }).locator('b').innerText(),
      '৳155.00',
    );
    await preview('Save draft');
    await field('Find refund').fill('9971234567890');
    await button('Search').click();
    await button('Open').click();
    await button('Submit for review').click();
    await button('Open').click();
    assert(await button('Approve refund').isDisabled());
    await compare(true);
    await access('VAT invoice · 6.3');
    await fill({
      'Invoice reference': 'TST-BD-1',
      Buyer: 'Test buyer',
      'Description 1': 'Sample',
      'Value excl. VAT 1': '120000',
      'VAT 1': '123.45',
    });
    await page.getByText('৳1,20,123.45').waitFor();
    assert.match(
      await page.locator('.accounting-date-caption').first().getAttribute('data-caption'),
      /^\d{2} [A-Za-z]{3} \d{4}$/,
    );
    await screenshot('vat');
    await preview();
    await page.getByRole('link', { name: 'Review sale' }).click();
    await wait('Sales register');
    assert.equal(await field('VAT').inputValue(), '123.45');
    assert.equal(await field('Invoice reference').inputValue(), 'TST-BD-1');
    await field('Service').selectOption('Service fee');
    await preview();
    await access('VAT return · 9.1');
    await page.getByText('৳123.45').waitFor();
    await screenshot('return');
    await access('Permissions');
    await field('Receipt create').check();
    assert(await field('Receipt view').isChecked());
    await access('General Ledger');
    await access('Receipt');
    await page.setViewportSize({ width: 390, height: 844 });
    await button('More filters').click();
    await fit();
    await screenshot('mobile-register');
    await openReceipt();
    assert.equal(await field('Ticket no. 1').inputValue(), '9971234567890');
    await page.setViewportSize({ width: 390, height: 844 });
    await fit();
    await verifyRail();
    await screenshot('mobile-receipt');
    await access('VAT invoice · 6.3');
    await fit();
    await screenshot('mobile-vat');
    await page.reload();
    await wait('VAT invoice · 6.3');
    await button('Data List · 0').waitFor();
    page.off('request', monitor);
    assert.deepEqual(requests, []);
    process.stdout.write(
      'Preview drafts, split tender, tax registers, role matrix, reload clearing and no writes passed.\n',
    );

    await fit();
    await page.goto(base);
    await wait('Dashboard');
    await fit();
    await screenshot('mobile');
    await button('Workspace menu').click();
    await page.locator('nav summary').filter({ hasText: 'Master Entry' }).click();
    await page.getByRole('link', { name: 'Agents', exact: true }).click();
    await wait('Agents');
    await fit();
    await page.reload();
    await wait('Agents');
    const before = await ctx.cookies();
    await ctx.clearCookies();
    await page.goto(base + '/?view=agent');
    await wait('Sign in');
    await ctx.addCookies(before);
    await page.goto(base);
    await wait('Dashboard');
    await button('Sign out').click();
    await wait('Sign in');
    await fit();
    await page.goto(base + '/?view=agent');
    await wait('Sign in');
    assert.deepEqual(errors, []);
    process.stdout.write('Desktop, mobile, authentication, navigation and logout passed.\n');
  } finally {
    await browser.close();
  }
};
