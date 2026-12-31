// Run after building both editions. No connection to an application server.
// Only locally built styles, synthetic data and a test bundle are served to Chromium.
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, basename } from 'node:path';
import assert from 'node:assert/strict';
const web = fileURLToPath(new URL('../../apps/web/', import.meta.url));
const require = createRequire(join(web, 'package.json'));
const { chromium, expect } = require('@playwright/test');
const { build } = createRequire(require.resolve('tsx'))('esbuild');
const output = process.env.RECEIPT_TEST_OUTPUT;
if (output) mkdirSync(output, { recursive: true });
const widths = [1896, 1500, 1366, 1280, 1024, 768, 390, 320];
const origin = 'https://demo.invalid';
async function test(browser, bd) {
  const ed = bd ? 'BD' : 'MY';
  const dir = join(
    web,
    bd ? (process.env.BD_STAGED ? 'bd-expense-build' : 'bangladesh') : '',
    '.next/static',
  );
  const paths = readdirSync(dir, { recursive: true }).filter((path) => path.endsWith('.css'));
  const styles = paths
    .map((path) => [path, readFileSync(join(dir, path), 'utf8')])
    .filter(([, css]) =>
      /--font-sans|--sidebar|--ui-wash|receipt-compact|receipt-detail-page|receipt-payments|ex-row-actions|sc-dock|@font-face|receipt-method|workspace-trail|receipt-preview|bd-view-switch|.expense-scroll/.test(
        css,
      ),
    )
    .sort((a, b) => rank(a[1]) - rank(b[1]));
  function rank(css) {
    return css.includes('--font-sans')
      ? 0
      : css.includes('--ui-wash')
        ? 2
        : css.includes('receipt-payments')
          ? 5
          : css.includes('receipt-compact')
            ? 4
            : css.includes('receipt-detail-page')
              ? 3
              : 1;
  }
  for (const token of ['receipt-payments', 'sc-dock', 'receipt-row-tools', 'receipt-compact'])
    assert(
      styles.some(([, css]) => css.includes(token)),
      ed + ' missing ' + token,
    );
  const mock = {
    '@/entities/company-session':
      "export function useCompany(){return {company:{baseCurrency:'" +
      (bd ? 'BDT' : 'MYR') +
      "',legalName:'Demo'},caps:{permissions:['accounting.ledger.read']},timezone:'" +
      (bd ? 'Asia/Dhaka' : 'Asia/Kuala_Lumpur') +
      "',profile:{id:'demo',displayName:'Demo'}}}",
    '@/shared/print-branding': `
    import {useState} from 'react';
    export const BrandEnd=()=>null, BrandLogo=()=>null;
    export function usePrintBranding(kind, journal, enabled, ref) {
      const [ready,setReady] = useState(false);
      if(!enabled || ref?.voucherId!=='last' || ready) return {data:{}};
      return {isError:true,refetch:()=>setReady(true)};
    }
  `,
    '@/shared/workspace-link': "export default 'a'",
    './api': 'export class ApiError extends Error{}',
    './page-icon': 'export const SectionIcon=()=>null',
    './receipt-service': 'export const currentFlight=()=>undefined',
    './ticketing-data': "export {totalMoney} from '@/features/ticketing/receipt-a5-data'",
  };
  const bundle = await build({
    absWorkingDir: web,
    entryPoints: [fileURLToPath(new URL('./receipt-layout-fixture.jsx', import.meta.url))],
    nodePaths: [join(web, 'node_modules')],
    bundle: true,
    write: false,
    jsx: 'automatic',
    tsconfig: join(web, 'tsconfig.json'),
    loader: { '.css': 'empty' },
    define: {
      'process.env.NEXT_PUBLIC_WORKSPACE_EDITION': JSON.stringify(ed),
      'process.env.NODE_ENV': '"production"',
    },
    plugins: [
      {
        name: 'offline',
        setup(b) {
          b.onResolve({ filter: /.*/ }, (a) =>
            Object.hasOwn(mock, a.path) ? { path: a.path, namespace: 'demo' } : undefined,
          );
          b.onLoad({ filter: /.*/, namespace: 'demo' }, (a) => ({
            contents: mock[a.path],
            resolveDir: web,
          }));
        },
      },
    ],
  });
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  const assets = new Map(
    readdirSync(dir, { recursive: true })
      .filter((p) => p.endsWith('.woff2'))
      .map((p) => [basename(p), join(dir, p)]),
  );
  const html =
    '<html lang="' +
    (bd ? 'en-BD' : 'en-MY') +
    '"><head><meta name="viewport" content="width=device-width,initial-scale=1">' +
    styles.map(([path], i) => '<link rel="stylesheet" href="/static/' + i + '.css">').join('') +
    '</head><body><div id="root"></div><script src="/fixture.js"></script></body></html>';
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    assert.equal(url.origin, origin);
    const name = basename(url.pathname);
    if (url.pathname === '/')
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html>' + html,
      });
    if (name === 'fixture.js')
      return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
    if (name.endsWith('.css'))
      return route.fulfill({ contentType: 'text/css', body: styles[parseInt(name, 10)][1] });
    if (assets.has(name))
      return route.fulfill({ contentType: 'font/woff2', path: assets.get(name) });
    return route.abort();
  });
  await page.goto(origin, { waitUntil: 'commit', timeout: 8000 });
  const payments = page.locator('.receipt-payments');
  await payments.waitFor({ timeout: 8000 });
  for (const mode of ['editable', 'readonly', 'long', 'plain']) {
    await page.evaluate((m) => {
      window.showDemo(m);
    }, mode);
    await page.waitForFunction(() => document.fonts.status === 'loaded');
    const edits = payments.getByRole('button', { name: /Edit payment/ });
    await expect(edits).toHaveCount(mode === 'readonly' ? 0 : 2);
    if (mode !== 'plain') {
      await expect(payments.getByRole('link', { name: /^CPV-/ })).toHaveAttribute(
        'href',
        /event=pay#credit-pay$/,
      );
      await expect(payments.getByRole('link', { name: 'Journal' })).toHaveAttribute(
        'href',
        /\/posted\/journal$/,
      );
    }
    for (const width of widths) {
      await page.setViewportSize({ width, height: width >= 1280 ? 900 : 844 });
      await page.evaluate(async () => {
        document.documentElement.dataset.workspaceDensity =
          innerWidth === 1280 ? 'compact' : 'standard';
        window.scrollTo(0, 0);
        await document.fonts.ready;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      });
      const result = await page.evaluate(() => {
        const p = document.querySelector('.receipt-payments');
        const problems = [];
        const rect = (el) => el.getBoundingClientRect();
        if (document.documentElement.scrollWidth > innerWidth + 1) problems.push('page overflow');
        const rows = [...p.querySelectorAll('tbody tr')];
        for (const tr of rows) {
          const last = tr.querySelector('.receipt-actions-column');
          if (!last) continue;
          if (rect(last.previousElementSibling).right > rect(last).left + 1)
            problems.push('column overlap');
          const tools = [...last.querySelectorAll('button,a')];
          for (const [i, b] of tools.entries()) {
            const r = rect(b);
            if (
              !b.title ||
              !b.getAttribute('aria-label') ||
              r.width < 30 ||
              r.height < 30 ||
              r.height > 41 ||
              r.right > rect(last).right + 1 ||
              r.left < rect(last).left - 1 ||
              b.scrollWidth > b.clientWidth + 1
            )
              problems.push('action ' + b.outerHTML.slice(0, 114));
            if (i && (rect(tools[i - 1]).right + 4 > r.left || rect(tools[i - 1]).top !== r.top))
              problems.push('misaligned tools');
          }
        }
        const prints = [...document.querySelectorAll('.receipt-compact .receipt-row-print')].map(
          (b) => rect(b).right,
        );
        if (innerWidth >= 1280 && Math.max(...prints) - Math.min(...prints) > 1.1)
          problems.push('print alignment ' + prints);
        for (const t of document.querySelectorAll('[data-sample]')) {
          for (const b of t.querySelectorAll('button')) {
            const cell = rect(b.closest('td'));
            if (
              rect(b).height > 64 ||
              b.scrollWidth > b.clientWidth + 1 ||
              rect(b).right > cell.right + 1 ||
              rect(b).left < cell.left - 1
            )
              problems.push(t.dataset.sample + ' button');
          }
        }
        const chat = rect(document.querySelector('.sc-launch')),
          bar = rect(document.querySelector('.topbar'));
        if (chat.bottom > bar.bottom || chat.right > innerWidth)
          problems.push('chat outside header');
        return {
          problems,
          maxHeight: Math.max(...rows.map((r) => rect(r).height)),
          width: p.clientWidth,
          content: p.scrollWidth,
        };
      });
      if (
        output &&
        ((mode === 'editable' && [1896, 1366, 1024, 390].includes(width)) || result.problems.length)
      ) {
        await page.screenshot({ path: join(output, ed + '-' + mode + '-' + width + '.png') });
      }
      assert.deepEqual(
        result.problems,
        [],
        ed + ' ' + mode + ' ' + width + ' ' + JSON.stringify(result),
      );
      if (mode !== 'long')
        assert(result.maxHeight <= 76, ed + ' tall row ' + width + ' ' + JSON.stringify(result));
      if (width >= 1280)
        assert(
          result.content <= result.width + 1,
          ed + ' desktop overflow ' + mode + ' ' + width + ' ' + JSON.stringify(result),
        );
      if (mode === 'editable' && [1896, 390].includes(width)) {
        for (const [i, id] of ['first', 'last'].entries()) {
          await edits.nth(i).click({ timeout: 3000 });
          assert.equal(await page.locator('body').getAttribute('data-edit'), id);
        }
        for (const action of [/Print payment /, /Print CPV-/]) {
          await payments.getByRole('button', { name: action }).first().click({ timeout: 3000 });
          await expect(page.getByRole('dialog')).toBeVisible();
          await page.getByRole('button', { name: 'Close preview' }).click({ timeout: 3000 });
        }
        if (width === 1896) {
          const print = payments.getByRole('button', { name: /Print payment / }).last();
          const before = await print.boundingBox();
          await print.click({ timeout: 3000 });
          const retry = payments.getByRole('button', { name: 'Retry payment print' });
          await expect(retry).toBeVisible();
          assert.equal((await retry.boundingBox()).width, before.width);
          await retry.click({ timeout: 3000 });
          await expect(page.getByRole('dialog')).toBeVisible();
          await page.getByRole('button', { name: 'Close preview' }).click({ timeout: 3000 });
        }
        await expect(payments.locator('tfoot tr:last-child .amount')).toHaveText('1,500.00');
      }
    }
    process.stdout.write(ed + ' ' + mode + ' passed ' + widths.join(', ') + '\n');
  }
  await page.close();
  assert.deepEqual(errors, []);
}
const browser = await chromium.launch();
try {
  for (const bd of [false, true]) await test(browser, bd);
} finally {
  await browser.close();
}
