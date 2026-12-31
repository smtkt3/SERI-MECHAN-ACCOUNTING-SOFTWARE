// Local synthetic sessions. Exercise the real read paths and use a synthetic queue in memory.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  exceptionPageSchema,
  exceptionDetailSchema,
  exceptionSummarySchema,
} from '../../packages/contracts/dist/operations-exceptions.js';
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
    const build = bd
      ? readFileSync(
          new URL('../../apps/web/bangladesh/.next/BUILD_ID', import.meta.url),
          'utf8',
        ).trim()
      : '';

    const path = 'operations/exceptions';
    const btn = (name) => p.getByRole('button', { name, exact: true });
    try {
      await go('/settings');
      const card = p.locator('main a[href$="/settings/action-centre"]');
      await ready(card);
      await card.first().click();
      await ready(p.getByText('Follow-up rules', { exact: true }));
      await ready(p.getByText('Owner briefing', { exact: true }));
      await p.screenshot({ path: join(out, tag + '-policy.png') });
      const priority = p.getByLabel('Customer collections priority');
      await priority.selectOption('critical');
      await expect(priority).toHaveValue('critical');
      const assignee = p.getByLabel('Customer collections assignee');
      expect(await assignee.locator('option').count()).toBeGreaterThan(1);
      await assignee.selectOption({ index: 1 });
      await p.getByLabel('Daily email to my registered address').check();
      await ready(p.getByLabel(/Delivery hour/));
      await p.getByLabel(/Delivery hour/).selectOption('10');
      log('Owner settings, eligible assignees and digest time checked without saving');
      await go('/exceptions');
      const brief = p.locator('.ac-brief');
      await ready(brief);
      await ready(p.getByText(/^[0-9,]+ cases/));
      await p.screenshot({ path: join(out, tag + '-live.png') });
      const views = p.getByRole('group', { name: 'Action Centre views' });
      for (const name of ['My Tasks', 'Pending Review', 'History', 'Needs Action']) {
        const tab = views.getByRole('button', { name: new RegExp(name) });
        await tab.click();
        await expect(tab).toHaveAttribute('aria-pressed', 'true');
      }
      await btn('Ask Seri AI').click();
      await btn('What is overdue?').click();
      await ready(brief.getByText(/overdue follow-ups/));
      const status = brief.locator('[role="status"] small');
      await expect(status).not.toHaveText(/Checking question locally/);
      log(
        (await status.innerText()).includes('Local model')
          ? 'Local model and verified records'
          : 'Local rules and verified records',
      );
      await btn('What should I fix first?').click();
      await expect(status).not.toHaveText(/Checking question locally/);
      log(
        (await status.innerText()).includes('Local model')
          ? 'Priority model classification passed'
          : 'Priority rule response',
      );
      // Allow cold starts while still catching a build with the wrong server runtime.
      if (process.env.ACTION_REQUIRE_MODEL === '1') {
        await expect(async () => {
          await btn('What is overdue?').click();
          await expect(status).toHaveText(/Local model/, { timeout: 4500 });
          await ready(brief.getByText(/overdue follow-ups/));
        }).toPass({ timeout: 40000, intervals: [1000, 2000, 3000] });
        log('Model endpoint verified');
      }
      await btn('Close assistant').click();
      await btn('More options').click();
      await ready(btn('Export cases'));
      await btn('Full register').click();
      await ready(btn('Compact list'));
      await btn('Compact list').click();
      log('Live read, queues and briefing passed');
      const currency = bd ? 'BDT' : 'MYR';
      const row = {
        id: '01937400-0000-7000-8000-000000000001',
        reference: 'QA-01',
        rule: 'customer-debt-due',
        title: 'Customer balance overdue',
        category: 'receivables',
        sourceType: 'ticketing',
        sourceId: 'synthetic',
        sourceRevision: null,
        sourceReference: 'QA-232',
        sourcePath: '/ticketing/receipt',
        sourceLinkKind: 'workspace',
        department: 'Collections',
        severity: 'critical',
        status: 'open',
        disposition: null,
        sourceCondition: 'active',
        assigneeId: null,
        assigneeName: null,
        reassignmentRequired: false,
        detectedAt: '2026-12-29T08:00:00Z',
        lastObservedAt: '2026-12-30T08:00:00Z',
        sourceDueDate: null,
        deadline: null,
        snoozedUntil: null,
        amount: '120.0000',
        currency,
        recommendedAction: 'Compare collections',
        version: 1,
      };
      const second = {
        ...row,
        id: row.id.slice(0, -1) + '2',
        reference: 'QA-02',
        sourceReference: 'QA-233',
      };
      const summary = exceptionSummarySchema.parse({
        open: 2,
        critical: 2,
        assignedToMe: 0,
        overdue: 0,
        awaitingVerification: 0,
        resolvedToday: 0,
        acceptedRiskToday: 0,
        cancelledToday: 0,
        reminders: [],
        detectors: [],
        briefing: {
          day: '2026-12-30',
          unassigned: 2,
          recurred: 0,
          topics: [
            {
              label: 'Customer balance overdue',
              category: 'receivables',
              rule: row.rule,
              currency,
              amount: '240.0000',
              count: 2,
              urgent: 2,
              overdue: 0,
              recurring: 0,
            },
          ],
        },
      });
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
        } else if (url.pathname.startsWith('/api/erp/' + path)) {
          payload = {
            path: url.pathname.slice('/api/erp/'.length),
            method: req.method(),
            query: Object.fromEntries(url.searchParams),
            body: req.method() === 'PATCH' ? req.postDataJSON() : undefined,
          };
        } else if (req.method() === 'GET' || req.method() === 'HEAD') return route.fallback();
        else return route.abort();
        const batch = Array.isArray(payload);
        const items = batch ? payload : [payload];
        if (!items.every((item) => item?.method === 'GET')) return route.abort();
        if (!items.some((item) => item.path.startsWith(path))) return route.fallback();
        let answers;
        if (items.some((item) => !item.path.startsWith(path))) {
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
          if (!item.path.startsWith(path)) return answers[i];
          if (item.path === path + '/summary') return { ok: true, data: summary };
          if (item.path === path) {
            const parameters = action ? item.parameters : item.query;
            const grouped = parameters?.grouped === 'true' && !parameters?.cluster;
            const items = grouped
              ? [
                  {
                    ...row,
                    groupCount: 2,
                    groupAmount: '240.0000',
                    groupId: 'a'.repeat(32),
                    groupShared: false,
                  },
                ]
              : [row, second];
            return {
              ok: true,
              data: exceptionPageSchema.parse({
                items,
                caseTotal: 2,
                total: items.length,
                page: 1,
                pageSize: 25,
              }),
            };
          }
          if (item.path === path + '/' + row.id)
            return {
              ok: true,
              data: exceptionDetailSchema.parse({
                ...row,
                description: 'Synthetic case',
                allowedActions: ['claim'],
                activity: [],
                assignees: [],
                evidenceKind: 'customer_debt',
              }),
            };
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
      await go('/exceptions');
      await ready(btn('View 2'));
      await ready(p.locator('a.exception-bell[aria-label*="2 open"]'));
      await ready(brief);
      await p.screenshot({ path: join(out, tag + '-action.png') });
      await btn('Ask Seri AI').click();
      await btn('What amounts are affected?').click();
      await ready(brief.getByText(new RegExp(currency + ' 240.00')));
      await btn('View 2').click();
      await ready(p.getByText('Related cases', { exact: true }));
      await btn('Open').first().click();
      await ready(p.locator('dialog .ac-advice'));
      await expect(p.locator('dialog .ac-advice')).toContainText('Compare the receipt');
      await ready(p.locator('dialog').getByText('Source evidence', { exact: true }));
      await p.screenshot({ path: join(out, tag + '-case.png') });
      await btn('Close exception details').click();
      await p.getByRole('button', { name: /Back to groups/ }).click();
      await ready(btn('View 2'));
      await p.setViewportSize({ width: 390, height: 844 });
      await p.screenshot({ path: join(out, tag + '-mobile.png') });
      assert.ok(
        await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        'mobile page overflow',
      );
      assert.deepEqual(failures, []);
      log('Synthetic group, amounts, drill-down, advice and mobile passed');
    } catch (e) {
      await p.screenshot({ path: join(out, tag + '-error.png') });
      log(
        'Stopped on ' +
          new URL(p.url()).pathname.split('/').pop() +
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
