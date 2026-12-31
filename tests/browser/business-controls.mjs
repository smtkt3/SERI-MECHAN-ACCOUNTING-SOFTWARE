import { readFileSync } from 'node:fs';
// Read the installed local company workspaces. Intercept all business control writes in this browser.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { password } from './auth-fixture.mjs';
const { chromium, expect } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
const browser = await chromium.launch({ headless: true });
async function check(bd) {
  const edition = bd ? 'BD' : 'MY';
  const origin = bd ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
  const page = await browser.newPage({
    ignoreHTTPSErrors: !bd,
    viewport: { width: 1440, height: 960 },
  });
  page.setDefaultTimeout(45000);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const capture = async (key) => {
    if (process.env.EXPENSE_REVIEW)
      await page.screenshot({
        path: join(process.env.EXPENSE_REVIEW, edition + '-' + key + '.png'),
      });
  };
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.name));
  page.on('response', (r) => {
    if (r.url().includes('business/controls'))
      process.stdout.write(edition + ' controls ' + r.status() + '\n');
  });
  try {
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
    await page.getByRole('navigation', { name: 'Accounting navigation' }).waitFor();
    const base = origin + new URL(page.url()).pathname;

    const sample = JSON.parse(
      readFileSync(join(process.env.EXPENSE_REVIEW, edition + '-control-fixtures.json'), 'utf8'),
    );
    let inject = false,
      touched = 0;
    await page.route('**/*', async (route) => {
      const req = route.request(),
        payload = req.postData() ?? '';
      if (!(req.url().includes('business/controls') || payload.includes('business/controls')))
        return route.continue();
      if (req.method() !== 'GET' && !payload.includes('"method":"GET"')) return route.abort();
      const response = await route.fetch();
      if (!inject) return route.fulfill({ response });
      const raw = await response.text();
      const output = raw
        .split('\n')
        .map((line) => {
          if (!line.includes('"area"') || !line.includes('"rows"')) return line;
          const prefix = /^[0-9a-f]+:/.exec(line)?.[0] ?? '';
          const parsed = JSON.parse(line.slice(prefix.length), (k, v) => {
            if (v && Array.isArray(v.rows) && v.area) {
              const record = sample.find((r) => r.area === v.area);
              if (record) {
                touched++;
                return record;
              }
            }
            return v;
          });
          return prefix + JSON.stringify(parsed);
        })
        .join('\n');
      return route.fulfill({ response, body: output });
    });
    const pages = [
      ['daily-cash', 'Daily Cash Closing', '395.00'],
      ['collections', 'Collection Management', '260.00'],
      ['fixed-assets', 'Fixed Assets', 'Test printer'],
      ['profit-leakage', 'Profit Leakage', '-30.00'],
    ];
    await page
      .locator('a[href$="/daily-cash"]')
      .first()
      .waitFor({ state: 'attached', timeout: 25000 })
      .catch(() => {});
    for (const [key] of pages) {
      assert.ok(
        (await page
          .getByRole('navigation', { name: 'Accounting navigation' })
          .locator('a[href$="/' + key + '"]')
          .count()) || (await page.locator('a[href$="/' + key + '"]').count()),
        key + ' navigation missing',
      );
    }
    for (const synthetic of [false, true]) {
      inject = synthetic;
      for (const [key, title, expected] of pages) {
        if (synthetic) {
          await page.goto(base + '/' + key);
        } else {
          await page
            .locator('.control-links a[href$="/' + key + '"]')
            .first()
            .click();
        }
        await page.getByRole('heading', { name: title, exact: true }).first().waitFor();
        await page
          .locator('.ctl-stats')
          .waitFor({ timeout: 25000 })
          .catch(async (e) => {
            await capture('check-' + key);
            process.stderr.write(
              'Status ' +
                key +
                ' ' +
                (
                  await page
                    .locator('[role=alert]')
                    .first()
                    .textContent({ timeout: 1300 })
                    .catch(() => '')
                )?.slice(0, 155) +
                '\n',
            );
            throw e;
          });
        if (synthetic) {
          await expect(page.locator('.ctl')).toContainText(expected);
          if (key === 'fixed-assets') {
            await button('Review journal').click();
            await expect(page.locator('.ctl')).toContainText('Fixed asset · Review');
            await button('Back to asset').click();
          }
          if (key === 'collections') await expect(button('Save follow-up')).toBeVisible();
          if (key === 'profit-leakage') await expect(page.locator('.ctl-evidence')).toHaveCount(2);
          await capture('test-' + key);
          await page.setViewportSize({ width: 390, height: 844 });
          await page.waitForTimeout(180);
          assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
            key + ' page overflow',
          );
          await page.setViewportSize({ width: 1440, height: 960 });
        }
        process.stdout.write(
          edition +
            ' ' +
            key +
            ' ' +
            (synthetic ? 'synthetic browser' : 'installed GET') +
            ' passed\n',
        );
        if (!synthetic) {
          await page.goBack();
          await page.waitForURL(base);
        }
      }
    }
    assert.ok(touched >= 4);
    const nav = page.getByRole('navigation', { name: 'Accounting navigation' });
    await nav.locator('a[href$="/exceptions"]').first().click();
    await page.locator('.control-links').first().waitFor();
    await expect(page.locator('.control-links b')).toHaveCount(4);
    await expect(page.locator('.control-links b')).toHaveText(
      [/^\d+$/, /^\d+$/, /^\d+$/, /^\d+$/],
      {
        timeout: 25000,
      },
    );
    await nav.locator('a[href$="/calendar"]').first().click();
    await page
      .getByRole('heading', { name: /Calendar/i })
      .first()
      .waitFor();
    assert.deepEqual(errors, []);
    process.stdout.write(edition + ' calendar, inbox and finance controls OK\n');
  } catch (e) {
    await capture('failure').catch(() => {});
    if (e?.message) process.stderr.write(e.message.slice(0, 360) + '\n');
    process.exitCode = 1;
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
    await page.close();
  }
}
try {
  await check(process.env.EXPENSE_EDITION === 'BD');
} finally {
  await browser.close();
}
