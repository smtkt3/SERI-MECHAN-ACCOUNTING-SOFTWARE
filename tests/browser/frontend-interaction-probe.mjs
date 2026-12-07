import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [sourceArgument, origin, output] = process.argv.slice(2);
if (!sourceArgument || !output || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
  throw new Error('Use a task-owned loopback fixture and evidence directory.');
const source = resolve(sourceArgument);
const { chromium, expect } = createRequire(join(source, 'apps/web/package.json'))(
  '@playwright/test',
);
const { password, verificationCode } = await import(
  pathToFileURL(join(source, 'tests/browser/auth-fixture.mjs')).href
);
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({
  baseURL: origin,
  viewport: { width: 1440, height: 900 },
  reducedMotion: 'reduce',
});
const page = await ctx.newPage(),
  checks = [];
const done = async (label) => {
  checks.push(label);
  await writeFile(
    join(output, 'interaction.json'),
    JSON.stringify({ browser: browser.version(), checks }, null, 2) + '\n',
  );
};
try {
  await page.goto('/sign-in');
  await page.getByLabel('Email address').fill('checker@workspace.example.invalid');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
  await page.waitForURL(/workspace\/[a-f0-9-]{36}\/[a-f0-9-]{36}\/?$/);
  const base = page.url().replace(/\/$/, '');
  const session = await (await ctx.request.get('/api/session')).json();
  const headers = {
    origin,
    'x-erp-action': 'same-origin',
    'x-workspace-session': session.generation,
  };
  const factors = await (
    await ctx.request.post('/api/session', { headers, data: { action: 'factors' } })
  ).json();
  const step = await ctx.request.post('/api/session', {
    headers,
    data: { action: 'verify', factorId: factors.factors[0].id, code: verificationCode },
  });
  assert.ok(step.ok());
  await page.goto(base);
  await page.getByRole('button', { name: 'Search records' }).waitFor();
  await page.keyboard.press('Control+k');
  await expect(page.locator('dialog[open]')).toBeVisible();
  await page.keyboard.press('Tab');
  assert.ok(
    await page.locator('dialog[open]').evaluate((el) => el.contains(document.activeElement)),
  );
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await done('Keyboard sign-in, command search open, focus containment and Escape dismissal');
  const rail = page.locator('aside#workspace-navigation');
  const initial = await rail.boundingBox();
  assert.ok(initial);
  await page.getByRole('button', { name: 'Collapse navigation' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Expand navigation' })).toBeVisible();
  const compact = await rail.boundingBox();
  assert.ok(compact && compact.width < initial.width);
  await page.getByRole('button', { name: 'Expand navigation' }).press('Enter');
  await done('Keyboard collapse and expand the desktop rail');
  await page.setViewportSize({ width: 390, height: 844 });
  const toggle = page.getByRole('button', { name: 'Toggle navigation' });
  await toggle.press('Enter');
  await expect(page.locator('.sidebar')).toHaveClass(/\bopen\b/);
  await page.keyboard.press('Tab');
  assert.ok(await rail.evaluate((el) => el.contains(document.activeElement)));
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await done('Mobile menu traps Tab while open and restores focus on Escape');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(base + '/trial-balance');
  const chooser = page.locator('.grid-columns').first();
  const columns = chooser.locator('summary');
  await columns.waitFor();
  const grid = chooser
    .locator('xpath=ancestor::div[contains(@class,"data-grid-tools")]/parent::div')
    .locator('table');
  const heading = grid.getByRole('columnheader').last();
  const columnName = await heading.innerText();
  await expect(chooser.locator('input[type=checkbox]')).toHaveCount(0);
  await columns.press('Enter');
  const visibility = chooser.getByRole('checkbox', {
    name: 'Show ' + columnName + ' column',
    exact: true,
  });
  await visibility.press('Space');
  const hiddenHeader = grid.locator('th').filter({ hasText: columnName }).last();
  await expect(hiddenHeader).toBeHidden();
  await page.emulateMedia({ media: 'print' });
  await expect(hiddenHeader).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
  await expect(hiddenHeader).toBeHidden();
  await columns.press('Enter');
  await expect(chooser.locator('input[type=checkbox]')).toHaveCount(0);
  await done(
    'Keyboard column chooser removes hidden form controls on close, hides the chosen column on screen and includes it in print',
  );
  await page.goto(base + '/ticketing/new-sale');
  const pnr = page.getByLabel('PNR', { exact: true }).first();
  await pnr.fill('XREF01');
  const addTicket = page.getByRole('button', { name: 'Add ticket', exact: true });
  await addTicket.press('Enter');
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label') || ''))
    .toMatch(/Passenger.*2|2.*Passenger/i);
  await done('Add ticket from the keyboard focuses the next passenger row');
  if ((await page.getByLabel('Payment method 1', { exact: true }).count()) === 0)
    await page.getByRole('button', { name: 'Add payment', exact: true }).click();
  await page.getByLabel('Payment method 1', { exact: true }).selectOption('bank');
  await page.getByLabel('Payment amount 1', { exact: true }).fill('15.50');
  const choices = page.getByLabel('Receiving account 1', { exact: true });
  let reloads = 0;
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) reloads++;
  });
  const popup = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Manage receiving accounts' }).click();
  const master = await popup;
  await master.getByRole('button', { name: 'New account', exact: true }).click();
  const code = '17' + String(Date.now()).slice(-7),
    name = 'Synthetic browser bank ' + code;
  await master.getByLabel('Account code', { exact: true }).fill(code);
  await master.getByLabel('Account name', { exact: true }).fill(name);
  await master
    .getByRole('combobox', { name: 'Sub group', exact: true })
    .selectOption('current_asset');
  await master
    .getByRole('combobox', { name: 'Asset account type', exact: true })
    .selectOption('bank_account');
  await master.getByRole('button', { name: 'Save account', exact: true }).click();
  await master.getByLabel('Search by account code or name').fill(code);
  const setup = master.getByRole('button', { name: 'Configure receiving ' + code });
  await setup.click();
  await master.getByRole('button', { name: 'Save receiving account', exact: true }).click();
  await expect(
    master.getByRole('button', { name: 'Save receiving account', exact: true }),
  ).toBeHidden();
  await page.bringToFront();
  await expect(choices.locator('option').filter({ hasText: name })).toHaveCount(1, {
    timeout: 15000,
  });
  await page.getByRole('button', { name: 'Refresh accounts', exact: true }).click();
  const added = choices.locator('option').filter({ hasText: name });
  await expect(added).toHaveCount(1);
  await choices.selectOption(await added.getAttribute('value'));
  await expect(pnr).toHaveValue('XREF01');
  await expect(page.getByLabel('Payment amount 1', { exact: true })).toHaveValue(/15\.50/);
  assert.equal(reloads, 0);
  await done(
    'New bank and effective receiving mapping arrive in an open unsaved receipt without losing PNR, ticket row or payment amount',
  );
  await page.screenshot({
    path: join(output, 'receipt-refreshed-bank.png'),
    animations: 'disabled',
  });
  await master.close();
  console.log(JSON.stringify({ checks }));
} finally {
  await browser.close();
}
