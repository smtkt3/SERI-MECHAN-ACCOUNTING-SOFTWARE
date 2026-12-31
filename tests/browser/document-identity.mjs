// Local synthetic sessions. Exercise the real read paths and intercept preference saves in memory.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  companyPrintingSchema,
  printedBrand,
} from '../../packages/contracts/dist/company-printing.js';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { password } from './auth-fixture.mjs';
const { chromium, expect } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
const browser = await chromium.launch({ headless: true });
try {
  for (const bd of [false, true]) {
    if (process.env.NAMES_EDITION && process.env.NAMES_EDITION !== (bd ? 'BD' : 'MY')) continue;
    const origin = bd ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
    const secret = bd ? process.env.BD_PREVIEW_PASSWORD : password;
    assert.ok(secret, 'The local Bangladesh preview must be configured');
    const p = await browser.newPage({
      ignoreHTTPSErrors: !bd,
      viewport: { width: 1366, height: 800 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    const failures = [];
    p.on('pageerror', (e) => failures.push(e.name));
    await p.route('**/*', (r) =>
      new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
    );
    p.setDefaultTimeout(90000);
    await p.goto(origin + '/sign-in');
    await expect(p.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled({
      timeout: 90000,
    });
    await p.getByLabel('Username or email address').fill(bd ? 'bd-admin' : 'administrator');
    await p.getByLabel('Password', { exact: true }).fill(secret);
    await p.getByRole('button', { name: 'Sign in', exact: true }).click();
    await p.waitForURL(/\/workspace\/[^/]+\/[^/]+/, { timeout: 90000, waitUntil: 'commit' });
    const root = new URL(p.url()).pathname;
    assert.equal(
      root,
      bd
        ? '/workspace/019b4a00-0faa-7000-8000-000000004868/019b4a00-0faa-7000-8001-000000004868'
        : '/workspace/01937000-0000-7000-8000-000000000001/01937000-0000-7000-8001-000000000001',
    );
    const demo = p
      .locator('.topbar .env-pill')
      .filter({ hasText: bd ? /BD test company/ : /Local synthetic data/ });
    await demo.waitFor({ state: 'attached' });
    if (bd) {
      const records = p.getByRole('button', { name: 'Company records', exact: true });
      const walkthrough = p.getByRole('button', { name: 'UI walkthrough', exact: true });
      await records.or(walkthrough).waitFor();
      if (await records.isVisible()) await records.click();
      await walkthrough.waitFor();
    }

    const tag = bd ? 'bd' : 'my';
    const log = (stage) => process.stdout.write(tag + ' ' + stage + '\n');
    const out = process.env.PAY_QA;
    assert.ok(out);
    const go = (path) => p.goto(origin + root + path, { waitUntil: 'domcontentloaded' });
    const ready = async (el) => expect(el.first()).toBeVisible({ timeout: 46000 });
    const sample = await p.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 220;
      canvas.height = 90;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#106c62';
      ctx.fillRect(0, 0, 220, 90);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 34px Arial';
      ctx.fillText('SKY  TRIP', 27, 57);
      return canvas.toDataURL().split(',')[1];
    });
    const image = {
      name: 'logo.png',
      mimeType: 'image/png',
      buffer: Buffer.from(sample, 'base64'),
    };
    const build = bd
      ? readFileSync(
          new URL('../../apps/web/bangladesh/.next/BUILD_ID', import.meta.url),
          'utf8',
        ).trim()
      : '';
    const path = 'integrations/portal-settings/branding';
    let state;
    let saved = 0;
    try {
      await go('/settings');
      const nav = p.locator('.sidebar .nav-division');
      const card = p.locator('main a[href$="/settings/integrations"]');
      await ready(card);
      assert.equal(await nav.locator('a[href$="/settings"]').count(), 1);
      assert.equal(
        await nav
          .locator(
            'a[href$="/settings/myinvois"],a[href$="/settings/bsplink"],a[href$="/settings/sabre"]',
          )
          .count(),
        0,
      );
      await card.first().click();
      await ready(p.locator('.integration-grid'));
      for (const label of [
        'Sabre',
        'Amadeus',
        'Travelport',
        'Worldspan',
        'IATA BSPlink',
        'Airline Direct NDC',
        'NDC Aggregators',
        bd ? 'Bangladesh NBR' : 'MyInvois',
      ])
        await expect(p.locator('.integration-shelf')).toContainText(label);
      assert.equal(
        await p.locator('.integration-grid a[href$="/settings/myinvois"]').count(),
        bd ? 0 : 1,
      );
      await p.screenshot({ path: join(out, tag + '-api.png') });
      log('Settings and integrations verified');
      await go('/settings/branding');
      await ready(p.getByLabel('Workspace name'));
      await p.route('**/*', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== origin) return route.abort();
        const action = bd && req.headers()['next-action'];
        let payload;
        if (action) {
          try {
            payload = JSON.parse(req.postData())[1];
          } catch {
            return route.abort();
          }
        } else if (url.pathname === '/api/erp/' + path) {
          payload = {
            path,
            method: req.method(),
            query: Object.fromEntries(url.searchParams),
            body: req.method() === 'PATCH' ? req.postDataJSON() : undefined,
          };
        } else if (req.method() === 'GET' || req.method() === 'HEAD') return route.fallback();
        else return route.abort();
        const batch = Array.isArray(payload);
        const items = batch ? payload : [payload];
        if (
          !items.every(
            (item) => item?.method === 'GET' || (item?.method === 'PATCH' && item.path === path),
          )
        )
          return route.abort();
        if (!items.some((item) => item.path === path)) return route.fallback();
        let answers;
        if (items.some((item) => item.path !== path)) {
          if (!items.every((item) => item.method === 'GET')) return route.abort();
          const response = await route.fetch();
          const line = (await response.text()).split('\n').find((x) => x.startsWith('1:'));
          if (!line) return route.fulfill({ response });
          try {
            answers = JSON.parse(line.slice(2));
          } catch {
            return route.fulfill({ response });
          }
        }
        const replies = items.map((item, i) => {
          if (item.path !== path) return answers[i];
          if (item.method === 'PATCH') {
            const profile = companyPrintingSchema.parse(item.body);
            saved++;
            state = { ...profile, version: profile.version + 1 };
          }
          if (!state) return;
          const document =
            item.method === 'PATCH' ? 'settings' : (item.query?.document ?? 'report');
          return { ok: true, data: printedBrand(state, { document }, false) };
        });
        if (replies.some((x) => !x)) return route.fallback();
        if (!action) return route.fulfill({ json: replies[0].data });
        return route.fulfill({
          contentType: 'text/x-component',
          body:
            '0:' +
            JSON.stringify({ a: '$@1', f: '', b: build }) +
            '\n1:' +
            JSON.stringify(batch ? replies : replies[0]) +
            '\n',
        });
      });
      await p.locator('.brand-assets input').nth(1).setInputFiles(image);
      await ready(p.locator('.brand-sample img'));
      await p.getByLabel('Workspace name').fill('Sky Trip');
      await p.getByLabel('Use company name and logo', { exact: false }).check();
      await p.getByLabel('Preview document').selectOption('report');
      await expect(p.locator('.brand-sample')).toContainText('Account statement');
      await p.screenshot({ path: join(out, tag + '-branding.png') });
      await p.getByRole('button', { name: 'Save branding' }).click();
      await ready(p.getByText('Company branding saved'));
      assert.equal(saved, 1);
      await ready(p.locator('.sidebar .company-title strong').filter({ hasText: 'Sky Trip' }));
      log('Preview, upload, workspace logo and intercepted save verified');
      await go('/settings/receipt-pricing');
      await ready(p.getByLabel('Show secondary currency'));
      const code = p.locator('.quote-prefs select');
      const available = await code.locator('option').allTextContents();
      log('Enabled currency choices ' + available.join(','));
      await p.getByLabel('Show secondary currency').uncheck();
      await expect(code).toBeDisabled();
      await p.getByLabel('Show secondary currency').check();
      for (const key of ['MYR', 'BDT', 'USD']) assert.ok(available.includes(key));
      await code.selectOption('USD');
      await p.getByLabel('Allow manual rate').check();
      await p.getByLabel('Show on printed receipts').check();
      await p.getByRole('button', { name: 'Save display currency' }).click();
      await ready(p.getByText('Currency preferences saved'));
      assert.equal(saved, 2);
      assert.ok(state.logo && state.referenceCurrency.enabled);
      await go('/ticketing/new-sale');
      const selector = p.getByLabel('Ticket display currency');
      await ready(selector);
      await expect(selector).toHaveValue('USD');
      await ready(p.getByLabel('USD price 1', { exact: true }));
      await selector.selectOption('');
      await expect(p.locator('.ticket-sale-grid.no-fx').first()).toBeVisible();
      await expect(
        p.locator('span[role=columnheader]').filter({ hasText: /^(BDT|USD|MYR) price$/ }),
      ).toHaveCount(0);
      const other = bd ? 'MYR' : 'BDT';
      await selector.selectOption(other);
      await ready(p.getByLabel('Manual exchange rate'));
      await p.getByLabel('Manual exchange rate').fill('-1');
      await expect(p.getByLabel('Manual exchange rate')).toHaveAttribute('aria-invalid', 'true');
      await p.getByLabel('Manual exchange rate').fill('1.25');
      await expect(p.locator('.ticket-display')).toContainText('1.25');
      await selector.selectOption(bd ? 'BDT' : 'MYR');
      await ready(p.getByLabel((bd ? 'BDT' : 'MYR') + ' price 1', { exact: true }));
      await p.setViewportSize({ width: 1920, height: 1000 });
      await ready(
        p.locator('span[role=columnheader]').filter({ hasText: (bd ? 'BDT' : 'MYR') + ' price' }),
      );
      await p.screenshot({ path: join(out, tag + '-receipt-ui.png') });
      log('Ticket column hide, currency change and labels verified');
      await go('/master-entry/route');
      await ready(p.locator('main table tbody tr'));
      await expect(p.locator('.report-identity img')).toBeAttached({ timeout: 45000 });
      await p.emulateMedia({ media: 'print' });
      await ready(p.locator('.report-identity img'));
      await p.pdf({
        path: join(out, tag + '-register.pdf'),
        preferCSSPageSize: true,
        printBackground: true,
      });
      assert.deepEqual(failures, []);
      log('Report print verified, zero submitted entries');
    } catch (e) {
      await p.screenshot({ path: join(out, tag + '-error.png') });
      log(
        'Stopped at ' +
          new URL(p.url()).pathname.split('/').pop() +
          ' saves ' +
          saved +
          ' page errors ' +
          failures.join(','),
      );
      throw e;
    } finally {
      await p.close();
    }
  }
} finally {
  await browser.close();
}
