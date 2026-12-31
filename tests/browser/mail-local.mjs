import { createRequire } from 'node:module';
import { password } from './auth-fixture.mjs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const { chromium, expect } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
const bd = process.argv.includes('--bd');
const portal = bd ? 'BD' : 'MY',
  origin = bd ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
const log = (s) => process.stdout.write(portal + ' ' + s + '\n');
const browser = await chromium.launch();
const page = await browser.newPage({
  ignoreHTTPSErrors: !bd,
  viewport: { width: 1500, height: 930 },
});
page.setDefaultTimeout(24000);
const out = process.env.MAIL_CHECK_DIR;
const shot = async (name) => {
  if (out) await page.screenshot({ path: join(out, portal + '-' + name + '.png') });
};
const btn = (name, p = page) => p.getByRole('button', { name, exact: true });
const label = (name, p = page) => p.getByLabel(name, { exact: true });
const modal = page.getByRole('dialog');
try {
  await page.goto(origin + '/sign-in');
  await label('Username or email address').fill(bd ? 'bd-admin' : 'administrator');
  await label('Password').fill(bd ? process.env.BD_PREVIEW_PASSWORD : password);
  await btn('Sign in').click();
  await page.waitForURL(/\/workspace\/[^/]+\/[^/]+/, { waitUntil: 'commit', timeout: 60000 });
  if (bd) {
    await btn('Company records').or(btn('UI walkthrough')).waitFor();
    if (await btn('Company records').isVisible()) await btn('Company records').click();
    await btn('UI walkthrough').waitFor();
    await page.waitForURL(/\/workspace\/019b4a00-.*4868$/);
  }
  const base = new URL(page.url()).pathname;
  await page.getByRole('navigation', { name: 'Accounting navigation' }).waitFor();
  const group = page
    .locator('details.workspace-nav-group')
    .filter({ has: page.locator('summary[aria-label="Mail Centre"]') });
  const expand = group.locator('summary');
  const openFolder = async (name) => {
    if ((await group.getAttribute('open')) === null) await expand.click();
    const link = group.getByRole('link', { name, exact: true });
    await link.click();
    const alignment = await link.locator('.mail-folder-label').evaluate((row) => {
      const [icon, title] = [...row.children].map((el) => el.getBoundingClientRect());
      return Math.abs(icon.top + icon.height / 2 - title.top - title.height / 2);
    });
    assert(alignment < 2);
    await expect(link).toHaveAttribute('aria-current', 'page', { timeout: 20000 });
    await page
      .getByText(/Local test mode/)
      .first()
      .waitFor();
    await expect(page.locator('.mc h1').first()).toHaveText(
      name === 'Overview' ? 'Mail Centre' : name,
    );
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    );
  };
  await expand.click();
  await expect(group.locator('li a')).toHaveCount(10);
  await expand.click();
  assert((await group.getAttribute('open')) === null);
  await openFolder('Overview');
  await page
    .getByText(/Local test mode/)
    .first()
    .waitFor();
  await shot('centre');
  log('Mail Centre loaded');
  await page.getByRole('link', { name: 'Email Management', exact: true }).last().click();
  await btn('Connect account').waitFor();
  await shot('settings');
  const foldersOnly = process.argv.includes('--folders');
  if (!process.argv.includes('--view')) {
    if (!foldersOnly) {
      for (const [title, key] of [
        ['Gmail / Google Workspace', 'google'],
        ['Microsoft 365', 'microsoft'],
        ['Custom SMTP', 'smtp'],
        ['Verified domain', 'domain'],
      ]) {
        const email = key + '.' + portal.toLowerCase() + '@example.test';
        if (!(await page.getByText(email, { exact: true }).count())) {
          await btn('Connect account').click();
          await modal.getByText(title, { exact: true }).click();
          await label('Sender email', modal).fill(email);
          if (key === 'domain') await modal.locator('[name=domain]').fill('example.test');
          if (key === 'google' && (await modal.getByText('Shared company sender').count())) {
            await modal.getByText('Shared company sender').click();
            await modal.locator('[name=department]').selectOption('Accounts');
          }
          await btn('Connect test account', modal).click();
          await modal.waitFor({ state: 'hidden' });
          await page.getByText(email, { exact: true }).first().waitFor();
        }
        const row = page.locator('.mc-sender').filter({ hasText: email });
        await btn('Test email', row).click();
        await page.getByText(/Test email queued/).waitFor();
        log(title + ' test request queued');
      }
      await expect(page.locator('.mc-sender').getByText('Test passed')).toHaveCount(4, {
        timeout: 30000,
      });
      await shot('senders');
      await page.goto(origin + base + '/mail');
      await btn('Compose').waitFor();
      await btn('Compose').click();
      await modal.locator('select').nth(1).selectOption('sales');
      const target = 'director' + Date.now() + '@example.test';
      await modal.locator('input[placeholder="name@example.test"]').fill(target);
      await btn('Preview email', modal).click();
      await btn('Send to test mailbox', modal).waitFor();
      await shot('preview');
      await btn('Send to test mailbox', modal).click();
      await modal.waitFor({ state: 'hidden' });
      const summary = page.locator('.mc-scroll tr').filter({ hasText: target }).first();
      await summary.getByText('Delivered', { exact: true }).waitFor({ timeout: 50000 });
      const download = page.waitForEvent('download');
      await btn('PDF', summary).click();
      const file = await download;
      if (out) await file.saveAs(join(out, portal + '-summary.pdf'));
      await btn('View', summary).click();
      await modal.getByText(/Ticket sales/).waitFor();
      await page.keyboard.press('Escape');
      log('Four local mailbox tests, preview, delivery, stored PDF and history passed');
      await btn('Compose').click();
      await label('Subject', modal).fill('QA draft');
      await btn('Save draft', modal).click();
      await modal.waitFor({ state: 'hidden' });
      await openFolder('Drafts');
      const draft = page.locator('tr').filter({ hasText: 'QA draft' }).first();
      await btn('Edit', draft).click();
      await expect(label('Subject', modal)).toHaveValue('QA draft');
      await label('To', modal).fill('test@bounce.test');
      await label('Message', modal).fill('Simulate a bounce');
      await btn('Preview email', modal).click();
      await btn('Send to test mailbox', modal).click();
      await modal.waitFor({ state: 'hidden' });
      await openFolder('Failed & bounced');
      await page.getByText('Bounced', { exact: true }).first().waitFor();
    } else {
      await openFolder('Drafts');
      await openFolder('Failed & bounced');
    }
    for (const f of [
      'Scheduled',
      'Sent mail',
      'Templates',
      'Mail contacts',
      'Bulk statements',
      'Test mailbox',
      'Compose email',
    ])
      await openFolder(f);
    await shot('mail-compose');
    await page.reload();
    await page
      .getByText(/Local test mode/)
      .first()
      .waitFor();
    await expect(group.getByRole('link', { name: 'Compose email', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await openFolder('Overview');
    log('All ten sidebar pages and deep link refresh passed');
    await shot('activity');
    if (!foldersOnly) log('Draft restore and bounced message verified');
  }
  await page.setViewportSize({ width: 390, height: 845 });
  await shot('phone');
  if (foldersOnly) {
    await btn('Toggle navigation').click();
    const mobileLink = group.getByRole('link', { name: 'Drafts', exact: true });
    await mobileLink.waitFor();
    await shot('mobile-folders');
    await mobileLink.click();
    await expect(page.locator('.mc h1')).toHaveText('Drafts');
    await page
      .getByText(/Local test mode/)
      .first()
      .waitFor();
    log('Mobile drawer and folder alignment passed');
  }
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
} catch (e) {
  await shot('error');
  const m = await page
    .locator('.mc [role=alert],.mc-notice.bad')
    .first()
    .textContent({ timeout: 1000 })
    .catch(() => null);
  if (m) log(m.slice(0, 145));
  throw e;
} finally {
  await browser.close();
}
