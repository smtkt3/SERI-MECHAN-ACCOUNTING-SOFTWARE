// Disposable browser profiles. Only test local settings, client validation and intercepted responses.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { password } from './auth-fixture.mjs';
const { chromium, expect } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
const browser = await chromium.launch({ headless: true });
try {
  for (const bd of [false, true]) {
    if (process.env.SOUND_EDITION && process.env.SOUND_EDITION !== (bd ? 'BD' : 'MY')) continue;
    const origin = bd ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
    const secret = bd ? process.env.BD_PREVIEW_PASSWORD : password;
    assert.ok(secret, 'The local Bangladesh preview must be configured');
    const context = await browser.newContext({
      ignoreHTTPSErrors: !bd,
      viewport: { width: 1366, height: 800 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    const p = await context.newPage();
    const failures = [];
    p.on('pageerror', (e) => failures.push(e.name));
    await p.route('**/*', (r) =>
      new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
    );
    p.setDefaultTimeout(35000);
    await p.addInitScript(() => {
      window.soundProbe = { notes: [], peak: 0, contexts: 0 };
      const starts = new WeakMap();
      const schedule = AudioParam.prototype.setValueAtTime;
      AudioParam.prototype.setValueAtTime = function (value, at) {
        starts.set(this, value);
        return schedule.call(this, value, at);
      };
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (...args) {
        window.soundProbe.notes.push(starts.get(this.frequency));
        return start.apply(this, args);
      };
      const original = AudioContext.prototype.createGain;
      const seen = new WeakSet();
      AudioContext.prototype.createGain = function () {
        const gain = original.call(this);
        if (!seen.has(this)) {
          seen.add(this);
          window.soundProbe.contexts++;
        }
        const connect = gain.connect;
        gain.connect = function (destination, ...args) {
          if (destination === this.context.destination) {
            const monitor = this.context.createAnalyser();
            monitor.fftSize = 1024;
            connect.call(this, monitor);
            const data = new Float32Array(monitor.fftSize);
            let n = 0;
            const sample = () => {
              monitor.getFloatTimeDomainData(data);
              window.soundProbe.peak = Math.max(window.soundProbe.peak, ...data);
              if (++n < 24) requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
          }
          return connect.call(this, destination, ...args);
        };
        return gain;
      };
    });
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

    const button = (name) => p.getByRole('button', { name, exact: true });
    const check = (name) => p.getByRole('checkbox', { name, exact: true });
    const probe = () => p.evaluate(() => window.soundProbe);
    const open = async (path) => {
      await p.goto(origin + root + path, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await p.locator('button.sound-trigger').waitFor({ timeout: 45000 });
    };
    const settings = async () => {
      await expect(
        p.getByRole('heading', { name: 'Sound & Notifications', exact: true }).first(),
      ).toBeVisible({ timeout: 45000 });
      await expect(button('Preview Saved')).toBeVisible({ timeout: 35000 });
    };
    const fit = async (width) => {
      await p.setViewportSize({ width, height: 850 });
      await expect
        .poll(() => p.evaluate(() => document.documentElement.scrollWidth - innerWidth))
        .toBeLessThanOrEqual(1);
      await expect(p.locator('.topbar .sound-trigger')).toBeVisible();
    };
    await open('/settings');
    const soundLink = p.locator('main a[href$="/settings/sounds"]').first();
    await soundLink.waitFor({ timeout: 45000 });
    await soundLink.click();
    await settings();
    assert.deepEqual((await probe()).notes, []);
    await expect(button('Mute sounds')).toBeVisible();
    const volume = p.getByRole('slider', { name: 'Sound volume' });
    await expect(volume).toHaveValue('25');
    await volume.press('ArrowRight');
    await expect(volume).toHaveValue('26');
    const previews = p.locator('button[aria-label^="Preview "]');
    assert.equal(await previews.count(), 16);
    for (let i = 0; i < 16; i++) {
      const before = (await probe()).notes.length;
      await previews.nth(i).click();
      await expect.poll(async () => (await probe()).notes.length).toBeGreaterThan(before);
      if (i === 0) await expect.poll(async () => (await probe()).peak).toBeGreaterThan(0.001);
    }
    assert.equal((await probe()).contexts, 1);
    await check('Saved').uncheck();
    await button('Mute Transactions & approvals').click();
    await expect(check('Posted to ledger')).not.toBeChecked();
    await button('Mute for 1 hour').click();
    await expect(button('Preview Added')).toBeDisabled();
    await expect(button('Unmute sounds')).toBeVisible();
    await p.reload({ waitUntil: 'domcontentloaded' });
    await settings();
    await expect(button('End quiet mode')).toBeVisible();
    await expect(volume).toHaveValue('26');
    await expect(check('Saved')).not.toBeChecked();
    assert.equal((await probe()).contexts, 0);
    await button('Unmute sounds').click();
    await expect(button('Mute for 1 hour')).toBeVisible();
    await expect(check('Posted to ledger')).not.toBeChecked();
    await button('Enable Transactions & approvals').click();
    await expect(check('Posted to ledger')).toBeChecked();
    await button('Mute sounds').click();
    const master = p.getByRole('switch', { name: 'Sound feedback' });
    await expect(master).not.toBeChecked();
    await master.check();
    await expect(button('Mute sounds')).toBeVisible();
    await volume.press('Home');
    await expect(button('Preview Updated')).toBeDisabled();
    await button('Unmute sounds').click();
    await button('Restore defaults').click();
    await expect(check('Saved')).toBeChecked();
    const sibling = await p.context().newPage();
    await sibling.goto(origin + '/sign-in', { waitUntil: 'commit' });
    await sibling.waitForLoadState('domcontentloaded');
    await sibling.evaluate(() => {
      const k = Object.keys(localStorage).find((key) => key.startsWith('erp.sounds.v1:'));
      const prefs = JSON.parse(localStorage.getItem(k));
      localStorage.setItem(k, JSON.stringify({ ...prefs, enabled: false }));
    });
    await expect(button('Unmute sounds')).toBeVisible();
    await sibling.close();
    await p.bringToFront();
    await button('Unmute sounds').click();
    await fit(1024);
    await fit(1280);
    await fit(1366);
    const avatar = await p.locator('.topbar .profile .initial').boundingBox();
    assert.ok(avatar && avatar.width >= 22);
    const reminders = await button('Preview Session warning').boundingBox();
    assert.ok(reminders && reminders.y + reminders.height <= 850);
    if (process.env.PAY_QA)
      await p.screenshot({ path: process.env.PAY_QA + '/' + (bd ? 'bd' : 'my') + '-sounds.png' });
    await fit(390);
    if (process.env.PAY_QA)
      await p.screenshot({ path: process.env.PAY_QA + '/' + (bd ? 'bd' : 'my') + '-compact.png' });
    await fit(1366);
    await open('/master-entry/sector');
    await button('Add sector').click();
    const name = p.locator('input[name=name]').first();
    await expect(name).toBeEmpty();
    // Capture only native required-field validation, no valid payload goes to a server.
    await button('Save sector').click();
    await expect.poll(async () => (await probe()).notes.length).toBe(1);
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    await button('Mute sounds').click();
    await p.waitForTimeout(500);
    await button('Save sector').click();
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    assert.equal((await probe()).notes.length, 1);
    await button('Unmute sounds').click();
    // No command from this form can reach either service. Simulate the HTTP or
    // server-action response locally, first rejected and then confirmed.
    let submitted = 0;
    const intercept = async (route) => {
      const request = route.request();
      if (request.method() === 'GET') return route.fallback();
      if (!request.postData()?.includes('KUL/CGP')) return route.abort();
      submitted++;
      const bad = submitted === 1;
      const fixture = bad
        ? { code: 'INVALID_INPUT', errors: [{ field: 'name', message: 'Check test sector' }] }
        : { id: '01937000-0000-7000-8001-000000000011', version: 1 };
      if (!bd) return route.fulfill({ status: bad ? 422 : 200, json: fixture });
      const result = bad
        ? { ok: false, status: 422, code: 'INVALID_INPUT', issue: fixture }
        : { ok: true, data: fixture };
      return route.fulfill({
        status: 200,
        contentType: 'text/x-component',
        body: '0:{"a":"$@1","f":""}\n1:' + JSON.stringify(result) + '\n',
      });
    };
    await p.route('**/*', intercept);
    await name.fill('KUL/CGP');
    await p.waitForTimeout(500);
    await button('Save sector').click();
    await expect.poll(() => submitted).toBe(1);
    await expect.poll(async () => (await probe()).notes.length).toBe(2);
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    await name.fill('KUL/CGP/DAC');
    await button('Save sector').click();
    await expect.poll(() => submitted).toBe(2);
    await expect(p.getByText('Sector saved.', { exact: true })).toBeVisible();
    await expect.poll(async () => (await probe()).notes.length).toBe(4);
    assert.deepEqual((await probe()).notes, [390, 390, 640, 850]);
    await p.unroute('**/*', intercept);
    await open('');
    const download = button('Export full report');
    await download.waitFor({ timeout: 50000 });
    const [report] = await Promise.all([p.waitForEvent('download'), download.click()]);
    assert.match(report.suggestedFilename(), /^debt-report-/);
    await expect.poll(async () => (await probe()).notes.length).toBe(1);
    assert.deepEqual((await probe()).notes, [810]);
    await report.delete();
    await expect(p.locator('.topbar .sound-trigger')).toBeVisible();
    assert.deepEqual(failures, []);
    process.stdout.write(
      (bd ? 'BD' : 'MY') +
        ' · 16 previews, audio signal, volume, categories, per-event toggle, quiet, reload, cross-tab mute, desktop/mobile, validation and export passed.\n',
    );
    await context.close();
  }
} finally {
  await browser.close();
}
