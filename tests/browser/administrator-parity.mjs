import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { password } from './auth-fixture.mjs';
import { compareScreens } from './compare-workspace-screens.mjs';

const contexts = [];

const { chromium, expect } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
const browser = await chromium.launch({ headless: true });
const restored = [
  '/approvals',
  '/close-review',
  '/exceptions',
  '/master-entry/fiscal-year',
  '/payment-vouchers/supplier',
  '/readiness',
  '/report-settings',
  '/settings/approval-rules',
  '/settings/refund-posting-policy',
  '/settings/staff',
  '/settings/currencies',
  '/ticketing/new-receipt',
  '/user-access/accessibility',
  '/user-access/events',
  '/user-access/history',
  '/user-access/register',
  '/user-access/roles',
];

async function checkRestored(page, nav, root) {
  const errors = [];
  let active = '';
  page.on('pageerror', () => errors.push(active + ' browser error'));
  page.on('response', async (res) => {
    if (res.status() >= 400) errors.push(active + ' HTTP ' + res.status());
    if (!res.request().headers()['next-action']) return;
    const location = active;
    const problem = (await res.text().catch(() => '')).match(
      /"ok":false,"status":(\d+),"code":"([A-Z_]+)"/,
    );
    if (problem) {
      const action =
        res
          .request()
          .postData()
          ?.match(/"path":"([a-z/-]+)/)?.[1] ?? 'unknown';
      errors.push([location, action, problem[1], problem[2]].join(' '));
    }
  });
  for (const path of restored) {
    active = path;
    const href = root + path;
    const anchor = nav.locator('a[href="' + href + '"]').first();
    const group = anchor.locator('xpath=ancestor::details[1]');
    if ((await group.count()) && !(await group.evaluate((el) => el.open)))
      await group.locator('summary').click();
    await anchor.click();
    await page.waitForURL((url) => url.pathname + url.hash === href);
    await page.locator('main .workspace-loading').waitFor({ state: 'hidden' });
    if (path.startsWith('/settings/') && path !== '/settings/currencies')
      await page.locator('main #' + path.split('/')[2]).waitFor();
    if (path === '/user-access/history') {
      await page.getByRole('heading', { name: 'Activity log' }).first().waitFor();
      assert.equal(
        await page.getByRole('button', { name: 'Verify to view activity log' }).count(),
        0,
      );
    }
    if (path === '/user-access/register') {
      await page.getByText('Local test invitations are saved here. No email is sent.').waitFor();
    }
    await page.waitForTimeout(1150);
    if (
      /Access restricted|Request could not be completed|Service unavailable|Too many requests|Something went wrong|This page could not be found/i.test(
        await page.locator('main').first().innerText(),
      )
    ) {
      errors.push(path + ' page error');
    }
    process.stdout.write('Checked ' + path + ' ' + JSON.stringify(errors) + '\n');
  }
  await page.getByRole('button', { name: 'New role', exact: true }).click();
  await page.getByRole('form', { name: 'New company role' }).getByLabel('Role name').waitFor();
  await page
    .getByRole('form', { name: 'New company role' })
    .getByRole('checkbox')
    .first()
    .waitFor();
  assert.deepEqual(errors, []);
}
// Exercise stateful accounting inputs without submitting either installed form.
async function checkEditors({ page, origin, root, bd }) {
  const main = page.locator('main');
  const button = (name) => main.getByRole('button', { name, exact: true });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.name));
  await page.goto(origin + root + '/payroll/settings');
  for (const name of ['Group A', 'Group B']) {
    await button('Add statutory group').click();
    const group = main
      .locator('fieldset')
      .filter({ has: page.getByLabel('Group name') })
      .last();
    await group.getByLabel('Group name').fill(name);
    const rule = group
      .locator('details')
      .filter({ has: page.locator('option[value="schedule"]') })
      .first();
    if (!(await rule.evaluate((el) => el.open))) await rule.locator('summary').first().click();
    await rule.getByLabel('Calculation method').selectOption('schedule');
    await rule.getByLabel(/Contribution bands/).fill(name === 'Group A' ? '*,1,2' : '*,3,4');
  }
  for (const [name, bands] of [
    ['Group A', '*,1,2'],
    ['Group B', '*,3,4'],
  ]) {
    const group = main.getByRole('group', { name, exact: true });
    assert.equal(await group.getByLabel(/Contribution bands/).inputValue(), bands);
  }
  await page.goto(origin + root + '/voucher-builder/new');
  const rows = main.locator('.svc-field-row');
  await button('Add field').waitFor();
  const before = await rows.count();
  await main.getByPlaceholder('VISA', { exact: true }).fill('test');
  assert.equal(await main.getByPlaceholder('VISA', { exact: true }).inputValue(), 'TEST');
  for (const label of ['Departure', 'Cabin']) {
    await button('Add field').click();
    await rows.last().getByLabel('Field label').fill(label);
  }
  await rows.last().getByLabel('Input type').selectOption('choice');
  await rows.last().getByLabel('Choices separated by commas').fill('Economy,Business');
  await button('Move up Cabin').click();
  assert.equal(
    await rows.nth(before).getByLabel('Choices separated by commas').inputValue(),
    'Economy,Business',
  );
  await button('Remove Departure').click();
  await button('Remove Cabin').click();
  assert.equal(await rows.count(), before);
  assert.deepEqual(errors, []);
  process.stdout.write(
    (bd ? 'BD' : 'MY') + ' payroll groups and voucher editor passed without saving\n',
  );
}

async function readMenu(bd) {
  const origin = bd ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
  const page = await browser.newPage({
    ignoreHTTPSErrors: !bd,
    viewport: { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(15000);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.goto(origin + '/sign-in');
  assert.equal(new URL(page.url()).origin, origin);
  if (process.env.ERP_UI_REVIEW) {
    await page.getByLabel('Username or email address').waitFor();
    await page.screenshot({
      path: join(process.env.ERP_UI_REVIEW, (bd ? 'BD' : 'MY') + '-login.png'),
    });
  }
  await page.getByLabel('Username or email address').fill(bd ? 'bd-admin' : 'administrator');
  await page
    .getByLabel('Password', { exact: true })
    .fill(bd ? process.env.BD_PREVIEW_PASSWORD : password);
  await button('Sign in').click();
  await page.waitForURL(/\/workspace\/[^/]+\/[^/]+/);
  if (bd) {
    await button('Company records').or(button('UI walkthrough')).waitFor();
    if (await button('Company records').isVisible()) {
      assert(
        process.argv.includes('--baseline'),
        'The local administrator should open company records',
      );
      await button('Company records').click();
    }
    await button('UI walkthrough').waitFor();
    await page.waitForURL(/\/workspace\/019b4a00-.*4868$/);
  }
  const nav = page.getByRole('navigation', { name: 'Accounting navigation' });
  await nav.getByRole('button', { name: 'Create', exact: true }).waitFor();
  await page.locator('main h1').first().waitFor();
  const root = new URL(page.url()).pathname;
  const paths = async (selector) =>
    nav.locator(selector).evaluateAll(
      (links, base) =>
        [
          ...new Set(
            links.map((a) => {
              const url = new URL(a.href);
              if (url.origin !== location.origin || !url.pathname.startsWith(base))
                throw Error('Unexpected location');
              return url.pathname.slice(base.length) + url.hash || '/';
            }),
          ),
        ].sort(),
      root,
    );
  const pages = await paths('a');
  await nav.getByRole('button', { name: 'Create', exact: true }).click();
  const create = await paths('a[aria-label^="Create ·"]');
  await page.keyboard.press('Escape');
  assert(pages.includes(bd ? '/settings/bd-vat' : '/settings/myinvois'));
  assert(!pages.includes(bd ? '/settings/myinvois' : '/settings/bd-vat'));
  assert(!pages.some((path) => path.startsWith('/settings#')));
  assert(create.includes('/ticketing/new-sale'));
  process.stdout.write(
    (bd ? 'BD' : 'MY') + ' sidebar ' + pages.length + ', Create ' + create.length + '\n',
  );
  if (bd && process.argv.includes('--restored')) await checkRestored(page, nav, root);
  contexts.push({ page, nav, root, bd, origin });
  return {
    pages: pages.map((path) => (path === '/settings/bd-vat' ? '/settings/myinvois' : path)).sort(),
    create,
  };
}
async function checkSettingsNavigation({ page, nav, root, origin, bd }) {
  const path = origin + root + '/settings';
  const overview = page.locator('#settings-overview');
  const search = overview.getByRole('searchbox', { name: 'Find a setting' });
  const cards = overview.locator('.settings-entry');
  const link = nav.locator('a[href="' + root + '/settings"]').first();
  const group = link.locator('xpath=ancestor::details[1]');
  if ((await group.count()) && !(await group.evaluate((el) => el.open)))
    await group.locator('summary').click();
  await link.click();
  await page.waitForURL(path);
  await search.waitFor();
  const expected = [
    '/settings/sign-in',
    '/settings/staff',
    '/settings/client-demo',
    '/settings/email',
    '/settings/receipt-pricing',
    '/payroll/settings',
    bd ? '/settings/bd-vat' : '/settings/myinvois',
    '/settings/branding',
    '/settings/bsplink',
    '/settings/sabre',
    '/readiness',
    '/settings/currencies',
    '/report-settings',
    '/voucher-builder',
    '/settings/approval-rules',
    '/settings/refund-posting-policy',
    '/settings/refund-rules',
  ];
  await expect(cards).toHaveCount(expected.length);
  const links = await cards.evaluateAll((elements) =>
    elements.map((el) => el.getAttribute('href')),
  );
  assert.equal(new Set(links).size, links.length);
  assert.deepEqual([...links].sort(), expected.map((path) => root + path).sort());
  assert(links.every((href) => href.startsWith(root + '/') && !href.includes('#')));
  const desktop = page.viewportSize();
  try {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      if (process.env.ERP_SETTINGS_SCREENSHOTS) {
        await overview.locator('.settings-directory').screenshot({
          path: join(process.env.ERP_SETTINGS_SCREENSHOTS, (bd ? 'BD-' : 'MY-') + width + '.png'),
        });
      }
      await search.fill('bsplink');
      await expect(search).toHaveValue('bsplink');
      await expect(cards).toHaveCount(1);
      assert.equal(await cards.first().getAttribute('href'), root + '/settings/bsplink');
      for (const [query, destination] of [
        ['statutory payroll', '/payroll/settings'],
        ['receipt pricing', '/settings/receipt-pricing'],
        ['email templates', '/settings/email'],
      ]) {
        await search.fill(query);
        await expect(cards).toHaveCount(1);
        await expect(cards.first()).toHaveAttribute('href', root + destination);
      }
      await search.fill('no matching option');
      await overview.getByText('No matching settings.').waitFor();
      await search.fill('');
      await expect(cards).toHaveCount(links.length);
    }
    await overview.locator('a[href$="/settings/bsplink"]').click();
    await page.waitForURL(path + '/bsplink');
    await page.locator('#bsplink').waitFor();
    await page.reload();
    await page.locator('#bsplink').waitFor();
    await page.goBack();
    await search.waitFor();
  } finally {
    if (desktop) await page.setViewportSize(desktop);
  }
  await page.goto(path);
  await search.fill('bsplink');
  await expect(search).toHaveValue('bsplink');
  await expect(cards).toHaveCount(1);
  await search.clear();
  await expect(cards).toHaveCount(links.length);
  for (const [fragment, target] of [
    ['bsplink', 'bsplink'],
    [bd ? 'bd-vat' : 'myinvois', bd ? 'bd-vat' : 'myinvois'],
    ['staff', 'staff'],
  ]) {
    await page.goto(path + '#' + fragment);
    await page.waitForURL(path + '/' + target, { timeout: 10000 });
    await page.locator(target === 'bd-vat' ? '.bd-vat' : '#' + target).waitFor();
    await expect(overview).toBeHidden();
  }
  await page.goto(path + '/approval-rules');
  const rules = page.getByRole('table', { name: 'Payment approval rules' });
  await expect(rules.locator('tbody tr')).toHaveCount(7);
  await expect(rules.locator('tbody select')).toHaveCount(21);
  await expect(rules.locator('tbody input')).toHaveCount(21);
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => document.fonts.ready);
    const clipped = await rules.evaluate((table) => {
      const bounds = table.parentElement.getBoundingClientRect();
      return [...table.querySelectorAll('tbody :is(select,input)')].filter((field) => {
        const box = field.getBoundingClientRect();
        const cell = field.closest('td').getBoundingClientRect();
        return (
          !box.width ||
          !box.height ||
          box.left < Math.max(bounds.left, cell.left, 0) - 1 ||
          box.right > Math.min(bounds.right, cell.right, innerWidth) + 1 ||
          box.top < cell.top - 1 ||
          box.bottom > cell.bottom + 1
        );
      }).length;
    });
    assert.equal(clipped, 0, 'Approval controls clipped at ' + width);
  }
  if (desktop) await page.setViewportSize(desktop);
  process.stdout.write(
    (bd ? 'BD' : 'MY') +
      ' Settings search, mobile, history, bookmarks and approval fields passed\n',
  );
}

try {
  const my = await readMenu(false);
  const bd = await readMenu(true);
  for (const key of ['pages', 'create']) {
    process.stdout.write(
      key +
        ' missing from BD ' +
        JSON.stringify(my[key].filter((p) => !bd[key].includes(p))) +
        '\n',
    );
    process.stdout.write(
      key +
        ' additional in BD ' +
        JSON.stringify(bd[key].filter((p) => !my[key].includes(p))) +
        '\n',
    );
  }
  if (!process.argv.includes('--baseline')) {
    for (const path of restored) assert(bd.pages.includes(path), path);
    for (const path of ['/payment-vouchers/supplier-new', '/ticketing/new-receipt'])
      assert(bd.create.includes(path), path);
    assert.deepEqual(bd, my);
    if (process.argv.includes('--presentation')) {
      const { reviewWorkspace } = await import('./workspace-presentation.mjs');
      await reviewWorkspace(
        contexts,
        my,
        process.argv.slice(process.argv.indexOf('--presentation') + 1),
      );
    }
    if (process.argv.includes('--workspace-controls')) {
      const { checkWorkspaceControls } = await import('./workspace-presentation.mjs');
      for (const ctx of contexts) await checkWorkspaceControls(ctx, expect);
    }
    if (process.argv.includes('--settings')) {
      for (const ctx of contexts) await checkSettingsNavigation(ctx);
    }
    if (process.argv.includes('--receipt-refund')) {
      const { checkReceiptRefund } = await import('./receipt-refund-check.mjs');
      for (const ctx of contexts) {
        const actorId = ctx.bd ? process.env.BD_ACTOR_ID : process.env.MY_ACTOR_ID;
        assert(actorId, 'Provide the local administrator ID for the receipt fixture');
        await checkReceiptRefund({ ...ctx, actorId });
      }
    }
    if (process.argv.includes('--screens'))
      await compareScreens(contexts, my, process.argv.slice(process.argv.indexOf('--screens') + 1));
    if (process.argv.includes('--editors')) {
      for (const ctx of contexts) await checkEditors(ctx);
    }
  }
} finally {
  await browser.close();
}
