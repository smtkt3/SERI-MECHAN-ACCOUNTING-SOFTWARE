import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { password } from './auth-fixture.mjs';

const { chromium } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
const bd = process.argv[2] === 'BD';
const releaseCheck = process.argv.includes('--release-check');
const origin = bd ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  ignoreHTTPSErrors: !bd,
  viewport: { width: 1440, height: 900 },
});
const page = await context.newPage();
const errors = [];
const responses = new Map();
page.on('response', (response) => {
  if (response.status() >= 400 && response.url().startsWith(origin + '/')) {
    responses.set(response.status(), (responses.get(response.status()) ?? 0) + 1);
  }
});
page.on('pageerror', (e) => errors.push(e.name + ' ' + e.message.slice(0, 80)));
page.setDefaultTimeout(12000);
const button = (name) => page.getByRole('button', { name, exact: true });
const out = (message) => process.stdout.write(message + '\n');
const nav = page.getByRole('navigation', { name: 'Accounting navigation' });
async function followSidebar(link) {
  if (page.url() === link) return;
  const { pathname, hash } = new URL(link);
  const target = nav
    .locator('a[href="' + pathname + hash + '"]' + (hash ? ',a[href="' + hash + '"]' : ''))
    .first();
  const group = target.locator('xpath=ancestor::details[1]');
  if ((await group.count()) && !(await group.evaluate((element) => element.open))) {
    await group.locator('summary').click();
  }
  await target.click();
  await page.waitForURL(link);
  await page.locator('main .workspace-loading').waitFor({ state: 'hidden' });
}
const checkFits = async (width) => {
  await page.setViewportSize({ width, height: 880 });
  await page.waitForTimeout(180);
  const result = await page.evaluate(() => {
    const header = document.querySelector('.topbar');
    const rect = header.getBoundingClientRect();
    return {
      width: innerWidth,
      overflow: Math.max(
        document.documentElement.scrollWidth - innerWidth,
        header.scrollWidth - header.clientWidth,
      ),
      outside: [...header.querySelectorAll('button,select,a')].filter(
        (el) => el.getBoundingClientRect().right > rect.right + 1,
      ).length,
    };
  });
  if (result.overflow > 1 || result.outside)
    errors.push(
      'Header or page overflow at ' +
        new URL(page.url()).pathname.split('/').pop() +
        ' ' +
        JSON.stringify(result),
    );
};
try {
  if (!['BD', 'MY'].includes(process.argv[2])) throw Error('Supply local MY or BD edition');
  await page.goto(origin + '/sign-in');
  assert.equal(new URL(page.url()).origin, origin);
  await page.getByLabel('Username or email address').fill(bd ? 'bd-admin' : 'administrator');
  await page
    .getByLabel('Password', { exact: true })
    .fill(bd ? process.env.BD_PREVIEW_PASSWORD : password);
  await button('Sign in').click();
  await page.waitForURL(/\/workspace\/[^/]+\/[^/]+/);
  await nav.getByRole('button', { name: 'Create', exact: true }).waitFor();
  if (bd) {
    await page.waitForURL(/\/workspace\/019b4a00-.*4868$/);
    await page.getByText('BD test company', { exact: true }).waitFor();
    await button('UI walkthrough').waitFor();
  }
  const root = page.url();
  const primary = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--primary'),
  );
  out(process.argv[2] + ' signed in, primary colour ' + primary);
  assert.equal(await page.locator('html').getAttribute('lang'), bd ? 'en-BD' : 'en-MY');
  assert.match(
    await page.getByLabel('Legal company').locator('option:checked').innerText(),
    bd ? /BDT/ : /MYR/,
  );
  if (releaseCheck || process.argv.includes('--all-links')) {
    const links = await nav
      .locator('a')
      .evaluateAll((items) => [...new Set(items.map((a) => a.href))]);
    assert.ok(links.length > 0);
    if (releaseCheck) {
      for (const path of ['/ticketing', '/cash-flow', '/settings', '/payroll']) {
        assert.ok(links.includes(root + path), 'Required section missing ' + path);
      }
    }
    for (const link of links) {
      assert.ok(link === root || link.startsWith(root + '/'));
      const route = link.slice(root.length) || '/';
      await followSidebar(link);
      await page.locator('main').first().waitFor();
      await page.waitForTimeout(2100);
      await page.locator('main .workspace-loading').waitFor({ state: 'hidden' });
      const text = await page.locator('main').first().innerText();
      const failure = text.match(
        /Service unavailable|Too many requests|Request could not be completed|Access restricted|Something went wrong|Application error|This page could not be found/i,
      );
      if (failure) {
        const code = await page
          .locator('main details .mono')
          .first()
          .textContent({ timeout: 500 })
          .catch(() => '');
        errors.push(route + ' ' + failure[0] + ' ' + (code?.match(/^[A-Z0-9_]+/)?.[0] ?? ''));
      }
      if (links.indexOf(link) % 10 === 9)
        out(
          'Checked ' +
            (links.indexOf(link) + 1) +
            ' targets ' +
            JSON.stringify({ errors, http: [...responses] }),
        );
    }
    out('Opened ' + links.length + ' distinct sidebar targets.');
    assert.deepEqual(errors, []);
    assert.deepEqual([...responses], []);
    await followSidebar(root);
    await nav.getByRole('button', { name: 'Create', exact: true }).waitFor();
  }
  for (const width of [1440, 1280, 1080, 1024, 768, 390, 360, 1440]) await checkFits(width);
  if (releaseCheck) {
    // Open a protected editor, leave it untouched and confirm that a fresh
    // request for it no longer succeeds after signing out of the same tab.
    const receipt = root + '/ticketing/new-sale';
    await page.goto(receipt);
    await page.getByRole('heading', { name: 'New Receipt', exact: true }).waitFor();
    await button('Submit').waitFor();
    await button('Sign out').click();
    const signedOut = (url) => url.origin === origin && url.pathname === '/sign-in';
    await page.waitForURL(signedOut);
    await page.goto(receipt);
    await page.waitForURL(signedOut);
    await button('Sign in').waitFor();
    assert.equal(await nav.count(), 0);
    out('Signed out from New Receipt and confirmed protected navigation requires sign-in.');
  } else {
    await button('Workspace appearance').click();
    await button('Dark').click();
    await button('Compact').click();
    await page.keyboard.press('Escape');
    await page.reload();
    await nav.getByRole('button', { name: 'Create', exact: true }).waitFor();
    await page.waitForSelector(
      'html[data-workspace-theme="dark"][data-workspace-density="compact"]',
    );
    await nav.getByRole('button', { name: 'Create', exact: true }).click();
    await nav.getByRole('link', { name: 'Create · New Receipt' }).waitFor();
    await page.keyboard.press('Escape');
    const star = nav.getByRole('button', { name: 'Add to favorites · Dashboard', exact: true });
    await star.click();
    await page.reload();
    await button('Favorites').click();
    await nav.getByRole('link', { name: 'Favorites · Dashboard' }).waitFor();
    await page.keyboard.press('Escape');
    out('Appearance, shortcuts and favorite persistence passed.');
    for (const route of ['/cash-flow', '/settings', '/payroll', '/voucher-builder', '/ticketing']) {
      if (!(await nav.locator('a[href="' + new URL(root).pathname + route + '"]').count())) {
        out('Role omits ' + route);
        continue;
      }
      await followSidebar(root + route);
      await page.locator('main h1,main h2').first().waitFor();
      await page.waitForTimeout(700);
      const screen = await page.locator('main').innerText();
      const failure =
        screen.match(
          /Service unavailable|Too many requests|Request could not be completed|Access restricted|Something went wrong|Opening page/i,
        ) ||
        (bd && screen.match(/MyInvois|MPERS|MFRS|Kuala Lumpur/i));
      if (failure) errors.push(route + ' ' + failure[0]);
      if (route === '/settings') {
        const home = page.locator('main #settings-overview');
        await home.locator('a[href$="/settings/' + (bd ? 'bd-vat' : 'myinvois') + '"]').waitFor();
        assert.equal(await page.locator('main #bsplink, main #myinvois, main .bd-vat').count(), 0);
      }
      out(route + ' checked.');
    }
    await button('View options').click();
    await page.getByRole('checkbox', { name: 'Show PNR column' }).uncheck();
    await button('Save current view').click();
    await page.reload();
    await page.getByRole('columnheader', { name: 'PNR', exact: true }).waitFor();
    await button('View options').click();
    await button('Load saved view').click();
    await button('View options').click();
    assert.equal(await page.getByRole('checkbox', { name: 'Show PNR column' }).isChecked(), false);
    await page.getByRole('columnheader', { name: 'PNR', exact: true }).waitFor({ state: 'hidden' });
    await button('Show all columns').click();
    await page.getByRole('columnheader', { name: 'PNR', exact: true }).waitFor();
    for (const width of [1280, 390]) await checkFits(width);
    out('Saved receipt columns and reset passed.');
  }
  assert.deepEqual(errors, []);
  assert.deepEqual([...responses], []);
} catch (e) {
  out('HTTP errors ' + JSON.stringify([...responses]));
  out(
    'Stage ' + (new URL(page.url()).pathname.split('/').pop() ?? '') + ' ' + JSON.stringify(errors),
  );
  throw e;
} finally {
  await browser.close();
}
