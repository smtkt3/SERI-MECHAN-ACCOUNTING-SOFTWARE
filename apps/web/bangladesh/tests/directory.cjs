// Runs only in an isolated test realm. Never enroll a development or customer account.
const assert = require('node:assert/strict');
const path = require('node:path');
assert.equal(process.env.BD_TEST_PROFILE, 'rehearsal');
assert.equal(path.basename(process.env.BD_TEST_DIR), 'Bangladesh-Development-Rehearsal');
const fixtureCode = require('./rehearsal-factor.cjs')('bd-admin', process.env.HQ_ADMIN_PASSWORD);

module.exports = async function testDirectory(page) {
  const id = Date.now().toString(36);
  const byName = (name) => page.getByRole('button', { name, exact: true });
  const save = async (item) => {
    const button = byName('Save ' + item);
    await button.waitFor();
    await button.click();
    await page.locator('dialog').waitFor({ state: 'detached' });
    await page.getByRole('cell', { name: 'BD ' + item + ' ' + id, exact: true }).waitFor();
  };
  for (const [nav, item] of Object.entries({
    Agents: 'agent',
    Customers: 'customer',
    Airlines: 'airline',
    Sectors: 'sector',
    Routes: 'route',
    Hotels: 'hotel',
  })) {
    await page.getByRole('link', { name: nav, exact: true }).click();
    await byName('Add ' + item).click();
    const modal = page.getByRole('dialog');
    await modal.getByLabel('Name', { exact: true }).fill('BD ' + item + ' ' + id);
    if (item === 'airline') await modal.getByLabel('Code').fill(id);
    if (item === 'sector') await modal.getByLabel('Flight type').selectOption('domestic');
    if (item === 'route') {
      await modal.getByLabel('Sector').selectOption({ label: 'Updated sector ' + id });
      await modal
        .getByLabel('Airline')
        .selectOption({ label: id.toUpperCase() + ' · Updated airline ' + id });
      await modal.getByLabel('Sell price', { exact: false }).fill('123456.78');
    }
    if (item === 'agent') {
      await byName('Verify to save').click();
      await modal.getByLabel('Authenticator code').waitFor();
      const seed = (await modal.locator('code').count())
        ? await modal.locator('code').innerText()
        : undefined;
      await modal.getByLabel('Authenticator code').fill(fixtureCode(seed));
      await byName('Confirm code').click();
    }
    await save(item);
    await byName('Edit BD ' + item + ' ' + id).click();
    await modal.getByLabel('Name', { exact: true }).fill('Updated ' + item + ' ' + id);
    await byName('Save ' + item).click();
    await page.locator('dialog').waitFor({ state: 'detached' });
    await page.getByRole('cell', { name: 'Updated ' + item + ' ' + id, exact: true }).waitFor();
    process.stdout.write('Verified ' + item + ' create and edit.\n');
  }
};
