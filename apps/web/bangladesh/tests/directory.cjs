// Runs only in an isolated test realm. Never enroll a development or customer account.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {
  createHmac,
  randomBytes,
  createCipheriv,
  createDecipheriv,
  createHash,
} = require('node:crypto');
const dir = process.env.BD_TEST_DIR;
assert.equal(process.env.BD_TEST_PROFILE, 'rehearsal');
assert.equal(path.basename(dir), 'Bangladesh-Development-Rehearsal');
const factor = path.join(dir, 'fixture.bin');
const key = createHash('sha256').update(process.env.HQ_ADMIN_PASSWORD).digest();
function fixtureCode(setup) {
  if (setup) {
    const iv = randomBytes(12);
    const enc = createCipheriv('aes-256-gcm', key, iv);
    const msg = Buffer.concat([enc.update(setup), enc.final()]);
    fs.writeFileSync(factor, Buffer.concat([iv, enc.getAuthTag(), msg]));
  }
  const blob = fs.readFileSync(factor);
  const dec = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
  dec.setAuthTag(blob.subarray(12, 28));
  const seed = Buffer.concat([dec.update(blob.subarray(28)), dec.final()]).toString();
  const bits = [...seed.replace(/=+$/, '')]
    .map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'))
    .join('');
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map((s) => parseInt(s, 2))))
    .update(buf)
    .digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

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
