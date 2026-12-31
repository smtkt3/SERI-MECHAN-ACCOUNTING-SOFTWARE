import { createHash } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { scan } from './compare-workspace-screens.mjs';

// Read-only local administrator walkthrough. Store order and constraints as a digest,
// never persist input values, cookies or staff identifiers in the comparison log.
const output = process.env.ERP_UI_REVIEW;
const before = process.env.ERP_UI_BASELINE;
const editors = {
  '/master-entry/account': 'New account',
  '/master-entry/agent': 'Add agent',
  '/master-entry/customer': 'New customer',
  '/master-entry/carrier': 'Add carrier',
  '/master-entry/sector': 'Add sector',
  '/master-entry/route': 'Add route',
  '/master-entry/source': 'Add source',
  '/master-entry/hotel': 'Add hotel',
  '/master-entry/fiscal-year': 'New fiscal year',
  '/payroll/employees': 'Add employee',
  '/user-access/roles': 'New role',
  '/ticketing': 'More filters',
};
const digest = (values) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const log = (s) => process.stdout.write(s + '\n');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const priority = [
  '/ticketing',
  '/ticketing/new-sale',
  '/ticketing/new-receipt',
  '/ticketing/refund',
  '/master-entry/agent',
  '/payroll',
  '/settings',
  '/approvals',
  '/general-statement',
  '/calendar',
  '/journals/new',
  '/payment-vouchers/new',
];
async function check(ctx, target, create) {
  const { page, bd, root, nav, origin } = ctx;
  const name = bd ? 'BD' : 'MY';
  const path = bd && target === '/settings/myinvois' ? '/settings/bd-vat' : target;
  const dest = root + (path === '/' ? '' : path);
  const id = name + (create ? ' create ' : ' ') + target;
  const issues = new Set();
  const pending = [];
  const fetching = new Set();
  const start = (request) => {
    if (request.headers()['next-action']) fetching.add(request);
  };
  const end = (request) => fetching.delete(request);
  page.on('request', start);
  page.on('requestfinished', end);
  page.on('requestfailed', end);
  const response = (res) => {
    if (res.status() >= 400) issues.add('HTTP ' + res.status());
    if (res.request().headers()['next-action'])
      pending.push(
        res
          .text()
          .then((body) => {
            const problem = body.match(/"ok":false,"status":(\d+),"code":"([A-Z_]+)"/);
            if (problem) issues.add(problem[1] + ' ' + problem[2]);
          })
          .catch(() => {}),
      );
  };
  const browserError = (e) => issues.add('JS ' + e.name);
  page.on('pageerror', browserError);
  page.on('response', response);
  const main = page.locator('main').first();
  const file =
    name +
    '-' +
    (create ? 'create-' : '') +
    (target.slice(1).replace(/[^a-z0-9-]/gi, '-') || 'dashboard');
  const screenshot = async (suffix = '') => {
    if (
      output &&
      (name === 'MY' ||
        priority.includes(target) ||
        target.startsWith('/settings/') ||
        target === '/')
    )
      await page.screenshot({ path: join(output, file + suffix + '.png'), animations: 'disabled' });
  };
  const controls = [];
  const loadingStates = new Set();
  // Navigation completes before the register, date policy and related rows arrive.
  // Wait for those actions and their follow-up requests before comparing forms.
  async function settled() {
    const deadline = Date.now() + 15000;
    do {
      if (!fetching.size) {
        await page.waitForTimeout(target === '/' || target === '/ticket-dashboard' ? 800 : 250);
        if (!fetching.size) {
          const loading = main.getByText(/^(Loading calendar|Loading report|Checking)(…|\.\.\.)?$/);
          if (!(await loading.first().isVisible())) return;
        }
      }
      await page.waitForTimeout(100);
    } while (Date.now() < deadline);
    throw Error('Page did not finish loading');
  }
  async function inspect(form = '') {
    await settled();
    const snapshot = await main.evaluate(scan, target);
    if (snapshot.error) issues.add(snapshot.error);
    if (snapshot.overflow > 1) issues.add('desktop overflow');
    if (!snapshot.heading && !snapshot.controls.length) issues.add('empty page');
    controls.push(...snapshot.controls, ...snapshot.dataControls);
    await screenshot(form);
  }
  try {
    if (create) await nav.getByRole('button', { name: 'Create', exact: true }).click();
    const link = nav
      .locator('a' + (create ? '[aria-label^="Create ·"]' : '') + '[href="' + dest + '"]')
      .first();
    const group = link.locator('xpath=ancestor::details[1]');
    if ((await group.count()) && !(await group.evaluate((el) => el.open)))
      await group.locator('summary').click();
    await link.click({ timeout: 6000 });
    await page.waitForURL(origin + dest);
    await page.locator('main .workspace-loading').waitFor({ state: 'hidden' });
    if (process.env.ERP_UI_STAGES === '1') {
      // Diagnose legacy snapshots taken mid-load without substituting them for
      // the settled form or weakening the final comparison.
      for (let i = 0; i < 12; i++) {
        const stage = await main.evaluate(scan, target);
        loadingStates.add(digest([...stage.controls, ...stage.dataControls]));
        await page.waitForTimeout(100);
      }
    } else await page.waitForTimeout(820);
    if (target === '/ticketing') await main.getByLabel('Receipts per page').waitFor();
    if (target === '/' || target === '/ticket-dashboard')
      await main.getByRole('button', { name: 'Weekly', exact: true }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await inspect();
    const open = editors[target];
    if (open && !create) {
      const launch = main.getByRole('button', { name: open, exact: true });
      if (target === '/payroll/employees' && (await launch.isDisabled())) {
        await main.getByText('Set up a statutory group first', { exact: true }).waitFor();
      } else {
        await launch.click({ timeout: 4000 });
        await page.waitForTimeout(430);
        await inspect('-editor');
      }
    }
    if (before || loadingStates.size) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(140);
      const excess = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (excess > 1) issues.add('mobile overflow ' + excess);
      if (excess > 1 || priority.includes(target)) await screenshot('-phone');
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await Promise.all(pending);
  } catch (err) {
    issues.add(err.name + ' ' + err.message.split('\n')[0].slice(0, 64));
    await page.keyboard.press('Escape').catch(() => {});
    await screenshot('-error').catch(() => {});
    await page.setViewportSize({ width: 1440, height: 900 });
  } finally {
    page.off('request', start);
    page.off('requestfinished', end);
    page.off('requestfailed', end);
    page.off('response', response);
    page.off('pageerror', browserError);
  }
  return {
    id,
    signature: digest(controls),
    count: controls.length,
    issues: [...issues],
    loadingStates: [...loadingStates],
  };
}
export async function reviewWorkspace(contexts, menu, only) {
  assert(output, 'Set ERP_UI_REVIEW to a private, local output directory');
  const index = new Map();
  const logName = 'presentation.jsonl';
  if (before)
    for (const row of (await readFile(join(before, logName), 'utf8'))
      .trim()
      .split('\n')
      .map(JSON.parse))
      index.set(row.id, row);
  const failures = [];
  const pages = [...new Set([...priority.filter((p) => menu.pages.includes(p)), ...menu.pages])];
  let total = 0;
  for (const [create, paths] of [
    [false, pages],
    [true, menu.create],
  ]) {
    for (const path of paths) {
      if (only.length && !only.includes(path)) continue;
      const start = Date.now();
      const rows = await Promise.all(contexts.map((ctx) => check(ctx, path, create)));
      for (const row of rows) {
        const earlier = index.get(row.id);
        if (before && (!earlier || earlier.signature !== row.signature))
          row.issues.push('controls ' + (earlier?.count ?? 'missing') + ' -> ' + row.count);
        if (row.issues.length) failures.push(row.id);
        await appendFile(join(output, logName), JSON.stringify(row) + '\n');
      }
      log(rows.map((row) => row.id + ' ' + row.count + ' ' + row.issues.join(',')).join(' | '));
      total++;
      await delay(Math.max(0, 1800 - (Date.now() - start)));
    }
  }
  assert(total > 0);
  if (!only.length) assert.equal(total, menu.pages.length + menu.create.length);
  log(total + ' page pairs, ' + failures.length + ' issues');
  assert.deepEqual(failures, []);
}

export async function checkWorkspaceControls({ page, root, bd, origin }, expect) {
  const label = bd ? 'BD' : 'MY';
  const main = page.locator('main');
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.name));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const shot = async (tag) => {
    if (output)
      await page.screenshot({
        path: join(output, label + '-' + tag + '.png'),
        animations: 'disabled',
      });
  };
  await page.bringToFront();
  await button('Search records').waitFor();
  await page.keyboard.press('Control+k');
  const dialog = page.locator('dialog[open]');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Tab');
  assert(await dialog.evaluate((el) => el.contains(document.activeElement)));
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  const rail = page.locator('aside#workspace-navigation');
  const initial = await rail.boundingBox();
  await button('Collapse navigation').press('Enter');
  await expect(button('Expand navigation')).toBeVisible();
  await expect.poll(async () => (await rail.boundingBox())?.width).toBeLessThan(initial.width);
  await button('Expand navigation').press('Enter');
  await page.locator('.sc-launch').click();
  await expect(page.getByRole('region', { name: 'Staff chat' })).toBeVisible();
  await button('Minimize chat').click();
  await expect(page.locator('.sc-launch')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const toggle = button('Toggle navigation');
  await toggle.press('Enter');
  await expect(rail).toHaveClass(/\bopen\b/);
  await page.keyboard.press('Tab');
  assert(await rail.evaluate((el) => el.contains(document.activeElement)));
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  const branch = page.getByLabel('Branch view', { exact: true });
  if (await branch.count())
    assert((await branch.boundingBox()).width > 110, 'Branch label clipped');
  log(label + ' keyboard search, sidebar, chat and mobile menu passed');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + root + '/ticketing');
  const rows = main.locator('.sale-register-table[aria-busy="false"]');
  await rows.waitFor();
  await button('Correction report').click();
  await expect(page.getByRole('dialog', { name: 'Receipt corrections' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  const detail = rows.locator('tbody a[href^="' + root + '/ticketing/"]').first();
  if (await detail.count()) {
    await detail.click();
    await main.getByText('Issued Tickets', { exact: true }).first().waitFor();
    await expect(main.getByRole('button', { name: 'Print Receipt', exact: true })).toBeVisible();
    log(label + ' existing receipt and print action passed');
  } else {
    await expect(main.getByText('No receipts match these filters')).toBeVisible();
    log(label + ' receipt list is empty for the selected dates');
  }
  for (const path of [
    '/ticket-parties',
    '/ticketing/documents',
    '/ticketing/receipt-vouchers',
    '/ticketing/new-sale',
  ]) {
    await page.goto(origin + root + path);
    await main.locator('h1').first().waitFor();
    await page.locator('main .workspace-loading').waitFor({ state: 'hidden' });
    if (path.endsWith('new-sale')) {
      await main.getByRole('combobox', { name: 'Source', exact: true }).click();
      await page.getByRole('listbox').getByRole('option').first().waitFor();
      await page.keyboard.press('Escape');
      await expect(main.locator('.ticket-sale-rail')).toBeVisible();
      await page.setViewportSize({ width: 1024, height: 900 });
      const meta = main.locator('.receipt-reference-fields');
      await expect(meta).toBeVisible();
      assert((await meta.getByLabel('Ticket count').boundingBox()).width >= 54);
      const row = main.locator('.sale-ticket-line').first();
      await expect(row).toBeVisible();
      const prices = row.locator('input[inputmode="decimal"]');
      await expect(prices).toHaveCount(3);
      assert(
        await prices.evaluateAll((fields) =>
          fields.every((field) => field.getBoundingClientRect().width >= 86),
        ),
        'Keep ticket amounts readable on tablets',
      );
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => {
        document.documentElement.dataset.workspaceTheme = 'dark';
      });
      await shot('entry-dark');
      await page.evaluate(() => {
        delete document.documentElement.dataset.workspaceTheme;
      });
    }
    await page.waitForTimeout(800);
    if (path === '/ticket-parties')
      await expect(main.getByRole('heading', { name: 'Customers and suppliers' })).toBeVisible();
    await expect(main).not.toContainText(
      /Service unavailable|Request could not be completed|Access restricted|Application error/,
    );
    await shot('more-' + path.split('/').at(-1));
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ media: 'print' });
    assert.equal(
      await page
        .locator('.shell')
        .evaluate((el) => getComputedStyle(el).getPropertyValue('--ui-wash').trim()),
      '',
      'Screen styles leaked into print',
    );
    await page.emulateMedia({ media: 'screen' });
    assert(
      await page
        .locator('.shell')
        .evaluate((el) => getComputedStyle(el).getPropertyValue('--ui-wash').length > 0),
    );
  }
  for (const path of ['/client-demo', '/reset-password']) {
    const res = await page.goto(origin + path);
    assert(res.ok(), label + ' ' + path + ' HTTP ' + res.status());
    await page.locator('h1,h2,[role=alert]').first().waitFor();
    await expect(page.locator('body')).not.toContainText(
      /Application error|This page could not be found/,
    );
  }
  assert.deepEqual(errors, []);
  log(
    label +
      ' ticket documents, receive vouchers, source selector, screen/print isolation, demo and reset passed',
  );
}
