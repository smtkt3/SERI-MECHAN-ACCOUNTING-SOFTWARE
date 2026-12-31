// Shared, read-only browser checks for the local report profiles.
import assert from 'node:assert/strict';
import { join } from 'node:path';

export async function checkDashboard({ expect, page, origin, root, name, folder, button }) {
  const shot = async (label) => {
    if (folder) await page.screenshot({ path: join(folder, name + '-' + label + '.png') });
  };
  const panel = (id) => page.locator('[data-area="' + id + '"]');
  const report = page.getByRole('group', { name: 'Ticket activity and balances' });
  await panel('sales').waitFor();
  await report.waitFor();
  await button('Weekly').waitFor();
  const rootUrl = origin + root;
  const refresh = button('Refresh dashboard');
  await expect(
    page.getByRole('link', { name: 'New Receipt', exact: true }).first(),
  ).toHaveAttribute('href', root + '/ticketing/new-sale');
  await expect(page.getByRole('navigation', { name: 'Quick actions' })).toBeVisible();
  await shot('home');
  await page.evaluate(() => document.fonts.ready);
  await expect(panel('controls')).toBeVisible();
  for (const period of ['Monthly', 'Yearly', 'Weekly']) {
    await button(period).click();
    await expect(button(period)).toHaveAttribute('aria-pressed', 'true');
    await expect(panel('sales')).toContainText('Sales trend');
    await expect(panel('rankings')).toContainText('Top B2B agents');
  }
  await panel('sales').locator('.insight-plot button').first().focus();
  await expect(panel('sales').locator('.insight-plot button').first()).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  for (const label of ['Ticket Summary', 'Due List', 'Ancillary profit']) {
    await button(label).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(
      label === 'Ancillary profit' ? 'Ancillary profitability' : label,
    );
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
  await button('Compare previous period').click();
  await expect(panel('overview')).toContainText('Change from', { timeout: 25000 });
  await button('Hide comparison').click();
  await button('Collapse Sales analytics').click();
  await expect(panel('rankings').getByRole('button', { name: 'Monthly' })).toBeVisible();
  await button('Customise').click();
  const layout = page.getByRole('dialog', { name: 'Customise dashboard' });
  await layout.getByRole('checkbox', { name: 'Recent transactions' }).uncheck();
  await button('Move Quick actions up').click();
  await button('Save layout').click();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await report.waitFor();
  await button('Expand Sales analytics').waitFor();
  await expect(panel('recent')).toHaveCount(0);
  assert.equal(await page.locator('[data-area]').first().getAttribute('data-area'), 'actions');
  await button('Customise').click();
  await button('Restore defaults').click();
  await button('Cancel').click();
  await expect(panel('recent')).toHaveCount(0);
  await button('Customise').click();
  await button('Restore defaults').click();
  await button('Save layout').click();
  await panel('recent').waitFor();
  await expect(panel('sales').getByRole('button', { name: 'Weekly' })).toBeVisible();
  await expect(page.locator('[data-area]').first()).toHaveAttribute('data-area', 'overview');
  await panel('finance').getByRole('button', { name: 'After Payables' }).click();
  if (folder) await panel('finance').screenshot({ path: join(folder, name + '-finance.png') });
  await expect(
    panel('finance').getByRole('heading', { name: 'Net After Payables', exact: true }),
  ).toBeVisible();
  await panel('finance').getByRole('button', { name: 'Before Payables' }).click();
  await button('View account breakdown').click();
  await expect(button('Export all accounts')).toBeVisible();
  await button('Hide account breakdown').click();
  await button('Collapse Control Reconciliation').click();
  await button('Expand Control Reconciliation').click();
  await page.locator('summary').filter({ hasText: 'Reporting dates' }).click();
  await button('Today').click();
  await button('Apply dates').click();
  await report.waitFor();
  await expect(panel('overview')).not.toContainText('Change from');
  await page.goto(rootUrl, { waitUntil: 'domcontentloaded' });
  await refresh.waitFor();
  await report.waitFor();
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect(refresh).toBeEnabled({ timeout: 20000 });
  await expect(panel('recent')).toContainText('posted receipts', { timeout: 15000 });
  for (const width of [1280, 820, 390]) {
    await page.setViewportSize({ width, height: 920 });
    await expect(report).toBeVisible();
    await shot('home-' + width);
    const clipped = await page
      .locator('[data-area]')
      .evaluateAll((nodes) =>
        nodes
          .filter(
            (n) =>
              n.scrollWidth > n.clientWidth + 2 || n.getBoundingClientRect().right > innerWidth + 2,
          )
          .map((n) => n.dataset.area),
      );
    assert.deepEqual(clipped, [], name + ' overflow at ' + width + ' ' + clipped.join(','));
  }
  await page.setViewportSize({ width: 1600, height: 990 });
  await page.evaluate(() => {
    document.documentElement.dataset.workspaceTheme = 'dark';
  });
  await shot('dark');
  await page.evaluate(() => {
    delete document.documentElement.dataset.workspaceTheme;
  });
  process.stdout.write(
    name +
      ' home, periods, comparison, dialogs, customisation, refresh, balances and responsive widths passed\n',
  );
}
