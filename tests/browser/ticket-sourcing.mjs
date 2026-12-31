// Local synthetic profiles only. No save or post calls. For posting use ../integration/receipt-multi-source-settlement.sql (check_customer_centre and check_supplier_centre).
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
    const dist = p.locator('.td-report');
    const say = (text) => process.stdout.write(edition + ' ' + text + '\n');
    const view = async (name) =>
      dist
        .getByRole('navigation', { name: 'Sourcing view' })
        .getByRole('button', { name, exact: true })
        .click();
    const snapshot = async (name) => {
      if (process.env.PAY_QA)
        await p.screenshot({
          path: process.env.PAY_QA + '/' + edition + '-sourcing-' + name + '.png',
          fullPage: true,
        });
    };
    const width = async () =>
      assert.ok(
        await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        'Page overflow',
      );
    const wait = async () => {
      await dist.getByRole('heading', { name: 'Ticket Sourcing', exact: true }).waitFor();
      await expect(dist).toContainText(bd ? 'BDT' : 'MYR');
      await width();
    };
    const check = async () => {
      await expect(dist.locator('.td-controls')).toContainText('Purchases and ledger match');
      const ledger = dist.locator('.td-controls details').first();
      await ledger.locator('summary').click();
      await expect(ledger).toContainText('Receivables');
      await expect(ledger.locator('tbody tr[data-match="false"]')).toHaveCount(0);
      await ledger.locator('summary').click();
      await view('By supplier');
      await dist.locator('.td-results button[aria-expanded]').first().click();
      await dist.locator('.td-expand a[href*="/ticketing/"]').first().waitFor();
      for (const name of ['By source', 'By airline', 'By staff', 'All tickets']) await view(name);
      await dist.locator('.td-screen a[href*="/ticketing/"]').first().waitFor();
      await dist.getByRole('button', { name: 'Sales', exact: true }).click();
      const search = dist.getByRole('searchbox');
      await search.fill('no-match-XYZ-451');
      await dist.getByText('No tickets match this selection.').waitFor();
      await dist.getByRole('button', { name: 'Reset', exact: true }).click();
      for (const label of ['Supplier', 'Branch', 'Staff', 'Source', 'Airline']) {
        const box = dist.locator('.td-filters label').filter({ hasText: label }).locator('select');
        if ((await box.locator('option').count()) > 1) {
          await box.selectOption({ index: 1 });
          await dist.locator('.td-screen a').first().waitFor();
          await box.selectOption({ index: 0 });
        }
      }
      const download = p.waitForEvent('download');
      await dist.getByRole('button', { name: 'Excel', exact: true }).click();
      const file = await download;
      assert.match(file.suggestedFilename(), /Ticket-Sourcing-.*xml$/);
      const chunks = [];
      for await (const chunk of await file.createReadStream()) chunks.push(chunk);
      const xml = Buffer.concat(chunks).toString();
      assert.equal((xml.match(/<Worksheet /g) ?? []).length, 6);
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
      await view('By supplier');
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
    try {
      if (!bd) {
        await p.goto(origin + root + '/master-entry/agent');
        await p
          .locator('.agent-centre')
          .getByRole('link', { name: 'Open', exact: true })
          .first()
          .click();
        await p
          .locator('.agent-tabs')
          .getByRole('button', { name: 'Ticket Sourcing', exact: true })
          .click();
        await wait();
        say('connected agent passed');
        await p.goto(origin + root + '/master-entry/supplier');
        await p.locator('a[aria-label^="Open IATA KUL"][href*="supplier="]').first().click();
        await p.locator('.td-preview').click();
        await dist
          .getByRole('navigation', { name: 'Distribution view' })
          .getByRole('button', { name: 'Walk-in customers', exact: true })
          .click();
        await dist.locator('.td-results .td-peer[href*="fromSupplier="]').first().click();
        await wait();
        const query = new URL(p.url()).searchParams;
        await expect(
          dist.locator('label').filter({ hasText: 'Supplier' }).locator('select'),
        ).toHaveValue(query.get('fromSupplier'));
        await dist.getByRole('button', { name: 'Reset', exact: true }).click();
        await snapshot('direct');
        await check();
        await dist.locator('.td-results .td-peer[href*="fromBuyer="]').first().click();
        await dist.getByRole('heading', { name: 'Ticket Distribution', exact: true }).waitFor();
        await expect(
          dist.locator('label').filter({ hasText: 'Buyer' }).locator('select'),
        ).toHaveValue(query.get('customer'));
        await dist.locator('.td-results button[aria-expanded]').first().waitFor();
        say('two-way buyer and supplier links passed');
      } else {
        await p.goto(origin + root + '/master-entry/agent');
        await p.locator('.agent-centre table').first().waitFor();
        if (!process.env.PAY_QA) throw Error('Provide QA folder with isolated BD fixture');
        const { readFileSync } = await import('node:fs');
        const samples = readFileSync(process.env.PAY_QA + '/bd-replay.json', 'utf8')
          .replace(/^\uFEFF/, '')
          .trim()
          .split(/\r?\n/)
          .map((line) => JSON.parse(line).sourcing);
        const selected = samples.slice(0, 2);
        assert.deepEqual(
          selected.map((s) => s.kind),
          ['direct', 'agent'],
        );
        const parties = selected.map(({ buyer, kind, distribution }) => ({
          id: buyer,
          kind,
          code: distribution.sales[0].buyerCode,
          name: distribution.sales[0].buyer,
          active: true,
          creditLimit: null,
          outstanding: '0',
          overdue: '0',
          availableCredit: null,
          applicableCredits: '0',
          termsDays: 0,
          phone: null,
        }));
        let denied = 0;
        const enrich = (input, result) => {
          if (input.path === 'travel/ticketing/lookups' && result?.ok)
            return {
              ...result,
              data: { ...result.data, customers: [...result.data.customers, ...parties] },
            };
          if (input.path !== 'business/controls/collections') return result;
          const args = input.parameters ?? {};
          const sample = selected.find((v) =>
            [args.customer, args.agent, args.sourcing].includes(v.buyer),
          );
          if (!sample) return result;
          // Nonexistent test identities must not reveal any live data. Only the
          // test page receives a snapshot captured inside a rolled-back transaction.
          if (args.sourcing) {
            assert.equal(result.ok, false);
            assert.equal(result.status, 403);
            denied++;
            return { ok: true, data: sample };
          }
          const data = {
            today: sample.today,
            profit: null,
            events: [],
            payments: [],
            contacts: [],
            changes: [],
            refunds: [],
            customer: args.customer,
            agent: args.agent,
            actor: sample.buyer,
            version: 0,
            held: false,
            rule: 'open',
            request: null,
            sales: '0',
            received: '0',
            serviceDue: '0',
            serviceSales: '0',
            serviceReceived: '0',
            entries: [],
            more: false,
          };
          return { ok: true, data };
        };
        await p.route(origin + '/**', async (route) => {
          const req = route.request();
          if (!req.headers()['next-action'] || !req.postData()?.includes('"path"'))
            return route.fallback();
          const payload = JSON.parse(req.postData(), (_key, v) =>
            v === '$undefined' ? undefined : v,
          );
          const batch = payload.find((x) => Array.isArray(x) && x[0]?.path);
          const items = batch ?? [payload.find((x) => x?.path)];
          if (
            !items.some(
              (x) =>
                ['business/controls/collections', 'travel/ticketing/lookups'].includes(x?.path) ||
                (x?.path === 'local/mail' && x.body?.action === 'flight'),
            )
          )
            return route.fallback();
          if (
            !items.every(
              (x) =>
                x.method === 'GET' ||
                (x.path === 'local/mail' && x.body.action === 'flight' && !x.body.confirm),
            )
          )
            throw Error('Expected read-only fixture requests');
          const response = await route.fetch();
          const raw = await response.text();
          const content = raw
            .split('\n')
            .map((line) => {
              if (!line.startsWith('1:')) return line;
              const data = JSON.parse(line.slice(2));
              const result = batch
                ? items.map((x, i) => enrich(x, data[i]))
                : enrich(items[0], data);
              return '1:' + JSON.stringify(result);
            })
            .join('\n');
          await route.fulfill({ response, body: content });
        });

        for (const party of parties) {
          const path = party.kind === 'direct' ? 'customer' : 'agent';
          await p.goto(
            origin +
              root +
              '/master-entry/' +
              path +
              '?' +
              path +
              '=' +
              party.id +
              '&search=' +
              encodeURIComponent(party.code),
          );
          await p
            .locator('.agent-tabs')
            .getByRole('button', { name: 'Ticket Sourcing', exact: true })
            .click();
          await wait();
          await snapshot(party.kind);
          await expect(dist.locator('.td-results .td-peer').first()).toHaveAttribute(
            'href',
            new RegExp('fromBuyer=' + party.id),
          );
          await expect(dist.locator('.td-controls')).toContainText('Card purchases');
          await check();
          say(path + ' isolated sample passed');
        }
        assert.ok(denied >= 2);
      }
      assert.deepEqual(failures, []);
    } catch (error) {
      await snapshot('failed').catch(() => {});
      throw error;
    } finally {
      await p.close();
    }
  }
} finally {
  await browser.close();
}
