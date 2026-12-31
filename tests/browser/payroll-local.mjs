// Local, read-only smoke checks. No browser writes to payroll or external services.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { password } from './auth-fixture.mjs';
const web = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const { chromium, expect } = web('@playwright/test');
const { addFinancialDecimals } = web('@erp/financial-math');
const expected = JSON.parse(
  readFileSync(
    new URL('../integration/fixture-payroll-cycle/expected.json', import.meta.url),
    'utf8',
  ),
);
const browser = await chromium.launch({ headless: true });
function register(country) {
  const branch = country === 'MY' ? 'KUL-HQ' : 'DAC';
  const sum = (rows, k) =>
    rows.reduce((value, row) => addFinancialDecimals(value, row[k]).toFixed(4), '0');
  const runs = expected[country]
    .map((record, i) => {
      const slips = record.people.map((person, index) => ({
        ...person,
        id: crypto.randomUUID(),
        employeeContributions: person.deducted,
        employerContributions: person.employer,
        advances: person.recovered,
        payableDays: 29,
        periodDays: 30,
        commission: '0',
        commissionBase: '0',
        commissionSources: [],
        rules: [
          {
            code: country === 'MY' ? 'EPF' : 'PF',
            employee: person.deducted,
            employer: person.employer,
          },
        ],
      }));
      const totals = {
        gross: record.gross,
        net: record.net,
        employeeContributions: sum(slips, 'deducted'),
        employerContributions: sum(slips, 'employer'),
        advances: record.recovery,
        commission: '0',
      };
      const payments = record.payments
        .filter((item) => i !== 2 || item.code === 'SALARY')
        .map((item) => ({ ...item, date: '2026-12-19', reference: 'TEST' }));
      return {
        id: crypto.randomUUID(),
        branch,
        period: record.period,
        state: 'posted',
        date: '2026-12-19',
        settled: i !== 2,
        employees: slips.length,
        people: slips,
        slips,
        totals,
        payments,
        dues: record.payments,
      };
    })
    .reverse();
  const employees = runs[0].slips.map((row) => ({
    ...row,
    startDate: '2026-01-01',
    endDate: null,
    eligibleDays: 30,
    profile: 'A',
    attendance: null,
  }));
  return {
    companyDay: '2026-12-19',
    currency: country === 'MY' ? 'MYR' : 'BDT',
    country,
    runs,
    employees,
    canPrepare: true,
    activePolicy: { version: 1 },
    profiles: [
      { name: 'A', rules: [{ code: country === 'MY' ? 'PCB' : 'TDS', method: 'certified' }] },
    ],
  };
}
async function test(bd) {
  const country = bd ? 'BD' : 'MY';
  const origin = bd ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
  const page = await browser.newPage({
    ignoreHTTPSErrors: !bd,
    viewport: { width: 1440, height: 960 },
  });
  page.setDefaultTimeout(45000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.name));
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.goto(origin + '/sign-in');
  assert.equal(new URL(page.url()).origin, origin);
  await page.getByLabel('Username or email address').fill(bd ? 'bd-admin' : 'administrator');
  await page
    .getByLabel('Password', { exact: true })
    .fill(bd ? process.env.BD_PREVIEW_PASSWORD : password);
  await button('Sign in').click();
  await page.waitForURL(/\/workspace\/[^/]+\/[^/]+/);
  if (bd) {
    await button('Company records').or(button('UI walkthrough')).waitFor();
    if (await button('Company records').isVisible()) await button('Company records').click();
    await button('UI walkthrough').waitFor();
    await page.waitForURL(/\/workspace\/019b4a00-.*4868$/);
  }
  const nav = page.getByRole('navigation', { name: 'Accounting navigation' });
  await nav.waitFor();
  const root = new URL(page.url()).pathname + '/payroll';
  const visit = async (path, selector) => {
    const target = origin + root + path;
    const link = page.locator('a[href="' + root + path + '"]:visible').first();
    if (path && (await link.isVisible())) {
      await link.click();
      await page.waitForURL(target);
    } else await page.goto(target);
    await selector.waitFor().catch(async (err) => {
      process.stdout.write(country + ' failed ' + path + ' ' + JSON.stringify(errors) + '\n');
      if (process.env.PAYROLL_REVIEW)
        await page.screenshot({ path: join(process.env.PAYROLL_REVIEW, country + '-failure.png') });
      throw err;
    });
    process.stdout.write(country + ' ' + (path || '/payroll') + ' ready\n');
    await expect(button('View sample payroll')).toHaveCount(0);
    assert.doesNotMatch(
      await page.locator('main').first().innerText(),
      /Service unavailable|Request could not be completed|Access restricted/i,
    );
  };
  const capture = async (suffix) => {
    if (process.env.PAYROLL_REVIEW)
      await page.screenshot({
        path: join(process.env.PAYROLL_REVIEW, country + '-' + suffix + '.png'),
        fullPage: true,
      });
  };

  await visit('', page.locator('.pay-summary'));
  await expect(
    nav
      .locator('details')
      .filter({ has: page.locator('a[href="' + root + '/settings"]') })
      .locator('summary')
      .first(),
  ).toContainText('Settings');
  await expect(nav.locator('a[href="' + root + '/commission"]')).toHaveCount(0);
  await visit('/employees', page.getByText('Employee register', { exact: true }));
  await visit('/advances', page.getByText('Advance register', { exact: true }));
  await visit('/attendance', page.getByText('Monthly attendance', { exact: true }));
  await visit('/new', page.getByText('Prepare monthly payroll', { exact: true }));
  await visit('/settings', button('Add statutory group'));
  for (const path of ['/payments', '/reports', '/commission', '/payslips'])
    await visit(
      path,
      page
        .getByText('No posted payroll in this period.', { exact: true })
        .or(
          page
            .locator('main :is(.pay-figures, [data-payroll-slip], .pay-payment-summary, table)')
            .first(),
        )
        .first(),
    );
  process.stdout.write(country + ' installed payroll sections passed without posting.\n');
  const fixture = register(country);
  await page.route(origin + '/**', async (route) => {
    const req = route.request();
    const action = bd && req.headers()['next-action'] && req.postData();
    const packet =
      action && action.startsWith('[')
        ? JSON.parse(action).find((x) => x?.path?.startsWith('business/payroll'))
        : null;
    const path = packet?.path ?? new URL(req.url()).pathname.split('/api/erp/')[1];
    if (!path?.startsWith('business/payroll')) return route.fallback();
    if ((packet?.method ?? req.method()) !== 'GET') return route.abort();
    const data =
      path === 'business/payroll' ? fixture : fixture.runs.find((run) => path.endsWith(run.id));
    if (!data) return route.abort();
    return packet
      ? route.fulfill({
          contentType: 'text/x-component',
          body: '0:' + JSON.stringify({ a: { ok: true, data } }) + '\n',
        })
      : route.fulfill({ json: data });
  });
  await visit('', page.locator('#payroll-register'));
  await expect(page.locator('.pay-summary strong').last()).toHaveText('0.00');
  await expect(page.locator('.pay-summary strong').nth(4)).toHaveText(
    await page.locator('.pay-summary strong').nth(3).innerText(),
  );
  await capture('dashboard');
  await visit('/reports', page.getByText('By employee', { exact: true }));
  await expect(page.getByText(/Pay check passed/)).toBeVisible();
  await expect(page.locator('main table').first().locator('tbody tr')).toHaveCount(1);
  await page.getByLabel('Report period', { exact: true }).selectOption('year');
  await expect(page.locator('main table').first().locator('tbody tr')).toHaveCount(3);
  await visit('/payments', page.locator('.pay-payment-summary'));
  await expect(page.locator('.pay-payment-summary strong').nth(1)).toContainText('0.00');
  await visit('/payslips', page.locator('[data-payroll-slip]').first());
  await expect(page.locator('[data-payroll-slip]')).toHaveCount(2);
  await page.getByLabel('Find employee').fill('DEMO-01');
  await expect(page.locator('[data-payroll-slip]')).toHaveCount(1);
  await capture('slip');
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('[data-payroll-private]').first()).toBeHidden();
  await expect(page.locator('[data-payroll-slip]')).toBeVisible();
  const pdf = await page.pdf({ format: 'A4', printBackground: true });
  assert.equal(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length, 1);
  await page.emulateMedia({ media: 'screen' });
  await visit('/new', button('Adjust payroll for Alex Sample'));
  await button('Adjust payroll for Alex Sample').click();
  await page.getByLabel('Overtime', { exact: true }).fill('5');
  await page.getByLabel('Overtime', { exact: true }).clear();
  await expect(page.getByText(/Check overtime/)).toHaveCount(0);
  await expect(page.getByLabel('Employer contribution', { exact: true })).toHaveCount(0);
  await page.getByLabel('Bonus / festival allowance').fill('80');
  await expect(page.getByText('Add a reference for the adjustment.')).toBeVisible();
  await page.getByLabel('Adjustment evidence').fill('Bonus test');
  await expect(page.getByText('Add a reference for the adjustment.')).toBeHidden();
  await page.getByLabel('Calculation reference').fill('TEST-REF');
  await button('Calculate preview').click();
  await expect(page.getByLabel('Employee deduction')).toBeFocused();
  await page.getByLabel('Employee deduction').fill('0');
  await expect(page.locator('.pay-edit-row [role=alert]')).toHaveCount(0);
  await button('Adjust payroll for Sam Example').click();
  await expect(page.locator('.pay-edit-row')).toHaveCount(1);
  const fields = await page
    .locator('.pay-edit-row input')
    .evaluateAll((nodes) => nodes.map((n) => Math.round(n.getBoundingClientRect().top)));
  assert(
    fields.length >= 4 && fields[0] === fields[1],
    'Adjustments should be side by side on desktop',
  );
  await capture('prepare');
  await page.setViewportSize({ width: 390, height: 844 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  assert.deepEqual(errors, []);
  process.stdout.write(
    country +
      ' payroll fixture dashboard, paid salary, annual and monthly reports, one-page payslip and adjustments passed.\n',
  );
  await page.close();
}
try {
  const country = process.env.PAYROLL_TEST_COUNTRY;
  assert(!country || country === 'MY' || country === 'BD');
  for (const bd of [false, true]) {
    if (!country || country === (bd ? 'BD' : 'MY')) await test(bd);
  }
} finally {
  await browser.close();
}
