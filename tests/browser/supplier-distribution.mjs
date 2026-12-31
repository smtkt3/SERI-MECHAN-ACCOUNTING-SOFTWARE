// Local synthetic profiles only. No save or post calls. For posting use ../integration/receipt-multi-source-settlement.sql (check_customer_centre and check_supplier_centre).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { password } from './auth-fixture.mjs';
const { chromium, expect } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
const browser = await chromium.launch({ headless: true });
try {
  for (const bd of [false, true]) {
    if (process.env.DIST_EDITION && process.env.DIST_EDITION !== (bd ? 'BD' : 'MY')) continue;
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
    p.setDefaultTimeout(35000);
    await p.goto(origin + '/sign-in');
    await expect(p.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled({
      timeout: 35000,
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

    const edition = bd ? 'BD' : 'MY';
    const centre = p.locator('.supplier-centre'),
      dist = centre.locator('.td-report');
    const tab = async (name) =>
      centre
        .getByRole('navigation', { name: 'Supplier sections' })
        .getByRole('button', { name, exact: true })
        .click();
    const view = async (name) =>
      dist
        .getByRole('navigation', { name: 'Distribution view' })
        .getByRole('button', { name, exact: true })
        .click();
    const width = async () =>
      assert.ok(
        await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        'Viewport overflow',
      );
    const snapshot = async (name) => {
      if (process.env.PAY_QA)
        await p.screenshot({
          path: process.env.PAY_QA + '/' + edition + '-distribution-' + name + '.png',
          fullPage: true,
        });
    };
    try {
      await p.goto(origin + root + '/master-entry/supplier');
      await centre
        .or(p.getByRole('heading', { name: 'Supplier Management', exact: true }))
        .first()
        .waitFor();
      const open = p.locator('a[aria-label^="Open "][href*="supplier="]');
      await open.first().waitFor();
      const iata = p.locator('a[aria-label^="Open IATA KUL"][href*="supplier="]');
      await ((await iata.count()) ? iata : open.first()).click();
      await centre.getByText('Supplier performance', { exact: true }).waitFor();
      await centre.locator('.td-preview').click();
      await dist.getByRole('heading', { name: 'Ticket Distribution', exact: true }).waitFor();
      await expect(dist).toContainText(bd ? 'BDT' : 'MYR');
      await width();
      await snapshot('start');
      const populated = async () => {
        await expect(dist.locator('.td-controls')).toContainText('Purchases and ledger match');
        const ledger = dist.locator('.td-controls details').first();
        await ledger.locator('summary').click();
        await expect(ledger.getByRole('columnheader', { name: 'GL difference' })).toBeVisible();
        await expect(ledger.locator('tbody tr[data-match="false"]')).toHaveCount(0);
        await ledger.locator('summary').click();
        await view('By agent');
        const first = dist.locator('.td-results button[aria-expanded]').first();
        await first.click();
        if (await dist.locator('.td-expand button[aria-expanded]').count())
          await dist.locator('.td-expand button[aria-expanded]').first().click();
        await dist.locator('.td-expand a[href*="/ticketing/"]').first().waitFor();
        for (const name of ['Walk-in customers', 'By airline', 'By staff', 'All tickets'])
          await view(name);
        await dist.locator('.td-screen a[href*="/ticketing/"]').first().waitFor();
        await dist.getByRole('button', { name: 'Margin', exact: true }).click();
        const search = dist.getByRole('searchbox');
        await search.fill('no-match-XYZ-451');
        await dist.getByText('No tickets match this selection.').waitFor();
        await dist.getByRole('button', { name: 'Reset', exact: true }).click();
        for (const label of ['Branch', 'Staff', 'Source', 'Airline']) {
          const box = dist.locator('label').filter({ hasText: label }).locator('select');
          if ((await box.locator('option').count()) > 1) {
            await box.selectOption({ index: 1 });
            await dist.locator('.td-screen a').first().waitFor();
            await box.selectOption({ index: 0 });
          }
        }
        const download = p.waitForEvent('download');
        await dist.getByRole('button', { name: 'Excel', exact: true }).click();
        const file = await download;
        assert.match(file.suggestedFilename(), /Ticket-Distribution-.*xml$/);
        const chunks = [];
        for await (const chunk of await file.createReadStream()) chunks.push(chunk);
        const xml = Buffer.concat(chunks).toString();
        assert.equal((xml.match(/<Worksheet /g) ?? []).length, 4);
        assert.ok(xml.includes('Payable checks'));
        assert.equal(
          await p.evaluate(
            (data) =>
              new DOMParser()
                .parseFromString(data, 'application/xml')
                .getElementsByTagName('parsererror').length,
            xml,
          ),
          0,
        );
        await view('By agent');
        await p.emulateMedia({ media: 'print' });
        await expect(dist.locator('.td-print table')).toBeVisible();
        await expect(dist.getByRole('button', { name: 'Excel', exact: true })).toBeHidden();
        const pdf = await p.pdf({ preferCSSPageSize: true, printBackground: true });
        assert.ok(pdf.length > 9000);
        await p.emulateMedia({ media: 'screen' });
        await p.setViewportSize({ width: 390, height: 844 });
        await width();
        await snapshot('mobile');
        await p.setViewportSize({ width: 1366, height: 800 });
        const compose = dist.getByRole('button', { name: 'Email summary', exact: true });
        await compose.click();
        await p.locator('textarea').filter({ visible: true }).first().waitFor();
        await p.getByRole('button', { name: 'Close mail dialog' }).click();
        process.stdout.write(
          edition +
            ' ticket drill-down, grouping, filters, Excel, PDF, mobile and mail preview passed\n',
        );
      };
      if (await dist.locator('.td-empty').count()) {
        await expect(dist.getByRole('button', { name: 'Excel', exact: true })).toBeDisabled();
        process.stdout.write(edition + ' connected empty state passed\n');
        if (bd && process.env.DIST_REPLAY === '1') {
          // Never insert sample transactions into the connected company. Replay only
          // this page's read result from two disposable, independently rolled-back runs.
          const read = async (name) =>
            JSON.parse(await readFile(process.env.PAY_QA + '/' + name + '.json', 'utf8'));
          const walk = await read('bd-sample'),
            agent = await read('bd-agent');
          assert.equal(agent.distribution.sales[0].kind, 'agent');
          const items = [...walk.items, ...agent.items.map((i) => ({ ...i, ref: 'QA-' + i.ref }))];
          const distribution = {
            sales: [...walk.distribution.sales, ...agent.distribution.sales],
            ledger: [...walk.distribution.ledger, ...agent.distribution.ledger],
          };
          await p.route('**/*', async (route) => {
            const request = route.request();
            if (
              new URL(request.url()).origin !== origin ||
              request.method() !== 'POST' ||
              !request.postData()?.includes('business/controls/collections')
            )
              return route.fallback();
            const resp = await route.fetch();
            const raw = await resp.text();
            const replay = raw
              .split('\n')
              .map((line) => {
                if (!line.includes('"distribution"') || !line.includes('"supplier"')) return line;
                const start = line.indexOf(':') + 1;
                const record = JSON.parse(line.slice(start));
                const data = record?.data;
                if (!record.ok || !data?.distribution || data.items.length) return line;
                return (
                  line.slice(0, start) +
                  JSON.stringify({ ...record, data: { ...data, distribution, items } })
                );
              })
              .join('\n');
            await route.fulfill({ response: resp, body: replay });
          });
          await centre.getByRole('button', { name: 'Refresh supplier' }).click();
          await dist
            .getByRole('button', { name: 'Example Agency', exact: true })
            .first()
            .waitFor({ timeout: 12000 });
          await expect(dist.locator('.td-stats')).toContainText('2,590.00');
          await expect(dist.locator('.td-stats')).toContainText('3,235.00');
          const agency = dist.getByRole('button', { name: 'Example Agency', exact: true });
          await expect(agency.locator('..').locator('..')).toContainText('47.49%');
          await agency.click();
          await expect(dist.locator('.td-expand')).toContainText('Seat');
          await expect(dist.locator('.td-expand tbody tr')).toHaveCount(3);
          await agency.click();
          await snapshot('replay');
          await populated();
        }
      } else await populated();
      await tab('Purchases');
      await tab('Ticket Distribution');
      await dist.waitFor();
      if (!bd && (await dist.locator('.td-results').count())) {
        await view('All tickets');
        const receipt = dist.locator('.td-screen a[href*="/ticketing/"]').first();
        const ref = (await receipt.innerText()).trim();
        await receipt.click();
        await p.waitForURL(/\/ticketing\/[a-f0-9-]{36}/);
        await expect(p.getByText(ref, { exact: true }).first()).toBeVisible({ timeout: 25000 });
      }
      assert.deepEqual(failures, []);
    } catch (error) {
      await snapshot('failure').catch(() => {});
      throw error;
    } finally {
      await p.close();
    }
  }
} finally {
  await browser.close();
}
