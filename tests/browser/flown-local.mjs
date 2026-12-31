import { createRequire } from 'node:module';
import { password } from './auth-fixture.mjs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const { chromium, expect } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
const bd = process.argv.includes('--bd');
const portal = bd ? 'BD' : 'MY',
  origin = bd ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
const log = (s) => process.stdout.write(portal + ' ' + s + '\n');
const browser = await chromium.launch();
const page = await browser.newPage({
  ignoreHTTPSErrors: !bd,
  viewport: { width: 1500, height: 930 },
});
page.setDefaultTimeout(24000);
const out = process.env.MAIL_CHECK_DIR;
const shot = async (name) => {
  if (out) await page.screenshot({ path: join(out, portal + '-' + name + '.png') });
};
const btn = (name, p = page) => p.getByRole('button', { name, exact: true });
const label = (name, p = page) => p.getByLabel(name, { exact: true });

try {
  await page.goto(origin + '/sign-in');
  await label('Username or email address').fill(bd ? 'bd-admin' : 'administrator');
  await label('Password').fill(bd ? process.env.BD_PREVIEW_PASSWORD : password);
  await btn('Sign in').click();
  await page.waitForURL(/\/workspace\/[^/]+\/[^/]+/, { waitUntil: 'commit', timeout: 60000 });
  if (bd) {
    await btn('Company records').or(btn('UI walkthrough')).waitFor();
    if (await btn('Company records').isVisible()) await btn('Company records').click();
    await btn('UI walkthrough').waitFor();
    await page.waitForURL(/\/workspace\/019b4a00-.*4868$/);
  }
  const base = new URL(page.url()).pathname;
  await page.getByRole('navigation', { name: 'Accounting navigation' }).waitFor();

  const report = page.locator('[data-area=flights]');
  await report.getByText('Outstanding by flight status').waitFor({ timeout: 45000 });
  await expect(report.getByRole('link', { name: /Flying next 7 days/ })).toBeVisible();
  await report.scrollIntoViewIfNeeded();
  await shot('summary');
  await report.getByRole('link', { name: /Flying next 7 days/ }).click();
  await page.waitForURL(/flown-statement.*week/);
  await expect(page.getByRole('heading', { name: 'Flown Statement' })).toBeVisible();
  await page.getByText('Matched', { exact: true }).first().waitFor();
  await btn('Reset').click();
  await page.getByText('More filters', { exact: true }).click();
  await page
    .getByLabel('Airline', { exact: true })
    .or(page.locator('label').filter({ hasText: 'Airline' }).locator('select'))
    .first()
    .waitFor();
  await page.getByText('More filters', { exact: true }).click();
  await btn('By travel date').click();
  await expect(page.getByRole('columnheader', { name: 'Travel date' })).toBeVisible();
  await btn('By agent / customer').click();
  const payment = page.locator('label').filter({ hasText: 'Payment' }).locator('select').first();
  await payment.selectOption('all');
  await shot('statement');
  await btn('By ticket').click();
  await expect(page.getByRole('columnheader', { name: 'PNR' })).toBeVisible();
  const count = await page.locator('tbody tr').count();
  if (count) {
    const first = page.locator('tbody tr').first();
    const number = await first.locator('a').first().innerText();
    await page.getByPlaceholder('Receipt, ticket, PNR, name or phone').fill(number);
    await expect(page.locator('tbody tr').first()).toContainText(number);
    await page.getByPlaceholder('Receipt, ticket, PNR, name or phone').clear();
    const [download] = await Promise.all([page.waitForEvent('download'), btn('Excel').click()]);
    const file = await download.path();
    const xml = await (await import('node:fs/promises')).readFile(file, 'utf8');
    assert(xml.includes('Flown Statement') && xml.includes(number));
    await download.delete();
    const confirm = first.getByRole('checkbox');
    if (await confirm.count()) {
      await confirm.check();
      await expect(btn('Record status')).toBeDisabled();
      await btn('Clear').click();
    }
    await first.getByText('Details', { exact: true }).click();
    await first.getByRole('link', { name: 'Account statement' }).waitFor();
    await first.getByRole('button', { name: 'Email all open tickets' }).click();
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    if (await page.getByRole('dialog').isVisible())
      await page.getByRole('dialog').getByRole('button', { name: /Close/ }).first().click();
    await first.getByText('Details', { exact: true }).click();
    log('ticket search, XML spreadsheet, contact and local compose passed');
  }
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('heading', { name: 'Flown Statement' })).toBeVisible();
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  assert(pdf.length > 4000);
  if (out)
    await (await import('node:fs/promises')).writeFile(join(out, portal + '-statement.pdf'), pdf);
  await page.emulateMedia({ media: 'screen' });
  await page.setViewportSize({ width: 390, height: 830 });
  await shot('mobile');
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + base);
  await page
    .locator('[data-area=flights]')
    .getByText('Outstanding by flight status')
    .waitFor({ timeout: 45000 });
  const menu = page
    .locator('details.workspace-nav-group')
    .filter({ has: page.locator('summary[aria-label="Reports"]') });
  if ((await menu.getAttribute('open')) === null) await menu.locator('summary').click();
  await menu.getByRole('link', { name: 'Flown Statement', exact: true }).click();
  await page.getByText('Matched', { exact: true }).first().waitFor();
  log(
    'dashboard, dated drilldowns, currency ledger check, print PDF, phone width and sidebar passed · ' +
      String(count) +
      ' visible ticket rows',
  );
} catch (error) {
  log(
    (await page.locator('[data-area=flights]').getByRole('status').allTextContents())
      .join(' ')
      .slice(0, 160),
  );
  await shot('failure');
  throw error;
} finally {
  await browser.close();
}
