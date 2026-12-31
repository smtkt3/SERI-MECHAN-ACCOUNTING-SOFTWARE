// Local synthetic sessions only. Only preview the confirmation dialog. PostgreSQL tests exercise writes.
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

    try {
      const open = async (path) => {
        await p.goto(origin + root + path, { waitUntil: 'domcontentloaded' });
        await expect(p.locator('.ac .approval-state').first()).toContainText('Approval OFF', {
          timeout: 65000,
        });
        await expect(p.locator('.ac-empty').first()).toBeVisible({ timeout: 60000 });
        assert(
          await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2),
          'The viewport must not overflow',
        );
      };
      const edition = bd ? 'BD' : 'MY';
      await open('/approvals');
      await expect(p.locator('.ac-stats strong')).toHaveCount(6);
      const menu = p
        .locator('aside details')
        .filter({ has: p.locator('summary[aria-label="Approvals"]') });
      await expect(menu.locator('a')).toHaveCount(6, { timeout: 30000 });
      if (process.env.PAY_QA)
        await p.screenshot({ path: process.env.PAY_QA + '/' + edition + '-centre.png' });
      await p.goto(origin + root + '/approvals/notifications', { waitUntil: 'domcontentloaded' });
      const notices = p.getByRole('table', { name: 'Owner notification rules' });
      await expect(notices.locator('tbody tr')).toHaveCount(14, { timeout: 60000 });
      await expect(notices.getByRole('checkbox')).toHaveCount(14);
      await p.getByLabel('Ticket refunds in-app', { exact: true }).check();
      await p.getByLabel('Ticket refunds email frequency').selectOption('daily');
      const minimum = p.getByLabel('Ticket refunds notification minimum');
      await minimum.fill('15.999');
      const saveNotices = p.getByRole('button', { name: 'Save notifications' });
      await expect(saveNotices).toBeDisabled();
      await minimum.fill('15.99');
      await expect(saveNotices).toBeEnabled();
      await p.getByRole('button', { name: 'Discard', exact: true }).click();
      const recipient = p.getByLabel('Staff member', { exact: true });
      if ((await recipient.locator('option').count()) > 1) {
        await recipient.selectOption({ index: 1 });
        await p.getByLabel('Copy settings from').selectOption('default');
        await p.getByRole('button', { name: 'Copy settings', exact: true }).click();
        await expect(notices.getByRole('button', { name: 'Use default', exact: true })).toHaveCount(
          14,
        );
        await p.getByRole('button', { name: 'Discard', exact: true }).click();
      }
      assert(
        await notices.evaluate((table) => {
          const rows = Array.from(table.querySelectorAll('tbody th'));
          return (
            rows.length === 14 &&
            rows.every(
              (row, index) =>
                getComputedStyle(row).position !== 'sticky' &&
                (index === 0 ||
                  row.getBoundingClientRect().top >=
                    rows[index - 1].getBoundingClientRect().bottom - 1),
            )
          );
        }),
        'Staff transaction labels must remain aligned and separate after scrolling',
      );
      await p.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      if (process.env.PAY_QA)
        await p.screenshot({
          path: process.env.PAY_QA + '/' + edition + '-notifications.png',
          fullPage: true,
        });
      await p.getByRole('button', { name: 'Notification history' }).click();
      await expect(
        p.getByText('No staff postings have matched your notification rules yet.'),
      ).toBeVisible({ timeout: 45000 });
      if (process.env.ISOLATED_OWNER_NOTICES === '1') {
        const { previewOwnerSave } = await import('./owner-notice-preview.mjs');
        await previewOwnerSave(p, edition, origin, expect);
      }
      await open('/approvals/pending');
      await open('/approvals/mine');
      await open('/approvals/history');
      await p.getByLabel('Search approvals').fill('sample only');
      await p.locator('.ac-tools form button').click();
      await expect(p.locator('.ac-empty').first()).toBeVisible({ timeout: 30000 });
      await p.goto(origin + root + '/approvals/settings', { waitUntil: 'domcontentloaded' });
      await expect(p.getByRole('table', { name: 'Posting authority' })).toBeVisible({
        timeout: 65000,
      });
      const matrix = p.getByRole('table', { name: 'Approval Matrix' });
      await expect(matrix.locator('tbody tr')).toHaveCount(14);
      await expect(p.getByRole('radio', { name: /Approval OFF/ })).toBeChecked();
      await expect(matrix.getByText('Direct', { exact: true })).toHaveCount(14);
      await expect(matrix.getByText('Mandatory review', { exact: true })).toHaveCount(0);
      const staffAlerts = matrix.getByRole('checkbox', { name: /staff posting alert/ });
      await expect(staffAlerts).toHaveCount(14);
      const saveAlerts = p.getByRole('button', { name: 'Save staff alerts' });
      await expect(saveAlerts).toBeDisabled();
      await staffAlerts.first().click();
      await expect(saveAlerts).toBeEnabled();
      await p.getByRole('button', { name: 'Discard', exact: true }).click();
      await expect(saveAlerts).toBeDisabled();
      await p.getByRole('radio', { name: /Custom/ }).check();
      await expect(p.getByText('Custom preview', { exact: true })).toBeVisible();
      await expect(matrix.locator('tbody tr')).toHaveCount(14);
      await expect(matrix.locator('select')).toHaveCount(14);
      const ownerChoices = ['Ticket refunds', 'Supplier payment corrections'];
      for (const label of ownerChoices) {
        const select = p.getByLabel(label + ' personal rule');
        await expect(select).toHaveValue('inherit');
        await select.selectOption('limit');
        await p.getByLabel(label + ' per posting').fill('75');
        await p.getByLabel(label + ' per day').fill('200');
        const alert = p.getByLabel(label + ' notify owner for all staff');
        await alert.check();
        await expect(alert).toBeChecked();
      }
      const personal = p.getByLabel('Standalone advances personal rule');
      await personal.selectOption('limit');
      await p.getByLabel('Standalone advances per posting').fill('100');
      await p.getByLabel('Standalone advances per day').fill('300');
      await p.getByLabel('Simulation transaction').selectOption('advance');
      await p.getByLabel('Simulation amount').fill('100.00');
      await expect(p.locator('.staff-matrix output')).toContainText('Direct');
      await p.getByLabel('Simulation amount').fill('100.01');
      await expect(p.locator('.staff-matrix output')).toContainText('Review required');
      await p.getByPlaceholder('Template name').fill('Browser preview');
      await p.getByRole('button', { name: 'Save as template' }).click();
      await personal.selectOption('review');
      await p.getByRole('button', { name: 'Apply template' }).click();
      await expect(personal).toHaveValue('limit');
      await matrix.evaluate((table) => {
        const region = table.closest('.table-region');
        region.scrollIntoView({ block: 'center' });
        region.scrollTop = region.scrollHeight;
      });
      const column = matrix.getByRole('columnheader', { name: 'Transaction', exact: true });
      await expect(column).toBeInViewport();
      await expect
        .poll(() =>
          column.evaluate((cell) => {
            const box = cell.getBoundingClientRect();
            const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            return cell.contains(top);
          }),
        )
        .toBe(true);
      if (process.env.PAY_QA)
        await p.screenshot({ path: process.env.PAY_QA + '/' + edition + '-custom.png' });
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
      await p.getByRole('button', { name: 'Remove template' }).click();
      await personal.selectOption('inherit');
      const saveDraft = p.getByRole('button', { name: 'Save routing draft', exact: true });
      await expect(saveDraft).toBeEnabled();
      for (const label of ownerChoices) {
        const select = p.getByLabel(label + ' personal rule');
        await expect(select).toHaveValue('limit');
        await select.selectOption('inherit');
        await p.getByLabel(label + ' notify owner for all staff').uncheck();
      }
      await expect(saveDraft).toBeDisabled();
      await p.getByRole('radio', { name: /Strict/ }).check();
      await expect(matrix.getByText('Direct', { exact: true })).toHaveCount(0);
      for (const name of [
        'Standalone advances',
        'Credit applications',
        'Post-sale ancillaries',
        'Ticket reissues',
      ]) {
        await expect(
          matrix.getByRole('row').filter({ hasText: name }).getByText('Review', { exact: true }),
        ).toBeVisible();
      }
      const staff = p.getByRole('combobox', { name: 'Staff member', exact: true });
      if (process.env.PAY_QA)
        await p.screenshot({ path: process.env.PAY_QA + '/' + edition + '-matrix.png' });
      await staff.selectOption({ index: 0 });
      await expect(matrix.getByText('No access', { exact: true }).first()).toBeVisible();
      await p.getByText('Custom limits by staff, role or branch', { exact: true }).click();
      await p.getByRole('button', { name: 'Add restriction' }).click();
      await p.getByRole('combobox', { name: 'Scope', exact: true }).selectOption('branch');
      await p.getByRole('combobox', { name: 'Applies to', exact: true }).selectOption({ index: 1 });
      await p.getByLabel(/Review above ·/).fill('500.00');
      await p.getByRole('button', { name: 'Remove', exact: true }).click();
      await expect(p.getByRole('button', { name: 'Activate Strict', exact: true })).toBeDisabled();
      await expect(
        p.getByRole('button', { name: 'Save routing draft', exact: true }),
      ).toBeDisabled();
      await p.getByText('Reviewer by staff, role or branch', { exact: true }).click();
      await p.getByLabel('Payments and expenses match', { exact: true }).selectOption('staff');
      await expect(
        p.locator('.ac-delegate-row').first().locator('select').nth(1).locator('option').nth(1),
      ).toBeAttached();
      await p.locator('summary').filter({ hasText: 'Temporary delegation' }).click();
      await expect(p.getByLabel('Payments and expenses delegate', { exact: true })).toBeVisible();
      await expect(p.getByRole('button', { name: 'Activate Strict', exact: true })).toBeDisabled();
      assert.deepEqual(failures, []);
      process.stdout.write(
        edition +
          ' Approval Centre, six destinations, staff notifications and history search, owner settings, routing off, assignments, Custom staff limits, simulation, template and delegation controls verified\n',
      );
    } finally {
      await p.close();
    }
  }
} finally {
  await browser.close();
}
