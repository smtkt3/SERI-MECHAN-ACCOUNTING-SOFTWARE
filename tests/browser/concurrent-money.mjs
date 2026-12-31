// Only installed synthetic profiles. One isolated browser context per staff member.
// Start all sign-ins together. Never retry passwords or submit accounting commands.
import { checkPay } from './pay-money.mjs';
import { checkReceive } from './receive-money.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { password } from './auth-fixture.mjs';
const { chromium, expect } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);
const log = (label, data) => process.stdout.write(label + ' ' + JSON.stringify(data) + '\n');
const volume = process.argv.includes('--volume');
const paced = volume && process.argv.includes('--paced');
const browser = await chromium.launch({
  headless: true,
  args: ['--disable-background-networking', '--disable-extensions', '--disable-gpu'],
});
const sessions = [];
const now = () => Math.round(performance.now());
const companies = [
  '/workspace/01937000-0000-7000-8000-000000000001/01937000-0000-7000-8001-000000000001',
  '/workspace/019b4a00-0faa-7000-8000-000000004868/019b4a00-0faa-7000-8001-000000004868',
];
async function together(work) {
  const results = await Promise.allSettled(sessions.map(work));
  for (const [i, result] of results.entries())
    if (result.status === 'rejected') {
      const { p, label, stage } = sessions[i];
      const alert = await p
        .locator('form [role=alert], main [role=alert]')
        .first()
        .textContent({ timeout: 500 })
        .catch(() => null);
      log(label, {
        stage,
        error: result.reason.name,
        location: new URL(p.url()).pathname.replace(/[a-f0-9-]{24,}/gi, 'scope'),
        failures: sessions[i].failures,
        reason: !alert
          ? undefined
          : /limit|often|many/i.test(alert)
            ? 'rate'
            : /unavailable/i.test(alert)
              ? 'unavailable'
              : /password/i.test(alert)
                ? 'validation'
                : 'alert',
        at: result.reason.stack
          ?.split('\n')
          .find((l) => l.includes('.mjs:'))
          ?.split('/')
          .pop()
          ?.slice(-60),
      });
    }
  assert.ok(
    results.every((r) => r.status === 'fulfilled'),
    'Check failed, see stage above',
  );
}
try {
  for (const bd of [false, true])
    for (const index of volume ? (bd ? [0, 1, 2, 3, 4] : [0, 1, 2]) : [0, 1]) {
      const staff = index !== 0;
      const username = (
        bd
          ? [
              'bd-admin',
              'bd-payroll-reviewer',
              'bd-payroll-treasury',
              'bd-voucher-reviewer-1',
              'bd-voucher-reviewer-2',
            ]
          : ['administrator', 'checker', 'executor']
      )[index];
      const origin = bd ? 'http://127.0.0.1:4868' : 'https://127.0.0.1:4866';
      const root = companies[bd ? 1 : 0],
        label = (bd ? 'BD' : 'MY') + (staff ? '-staff-' + index : '-admin');
      const p = await browser.newPage({
        ignoreHTTPSErrors: !bd,
        viewport: { width: 1366, height: 800 },
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      });
      p.setDefaultTimeout(35000);
      const ctx = {
        p,
        bd,
        staff,
        index,
        username,
        origin,
        root,
        label,
        stage: 'open',
        failures: [],
        submitted: 0,
        requests: 0,
      };
      sessions.push(ctx);
      await p.route('**/*', (r) =>
        new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
      );
      p.on('pageerror', (e) => ctx.failures.push(e.name));
      p.on('request', (r) => {
        if (
          ctx.stage === 'sign-in' &&
          r.method() === 'POST' &&
          ['/api/session', '/sign-in'].includes(new URL(r.url()).pathname)
        )
          ctx.submitted++;
      });
      p.on('response', (r) => {
        const path = new URL(r.url()).pathname;
        if (r.status() >= 400)
          ctx.failures.push(
            'HTTP ' +
              r.status() +
              ' ' +
              path
                .split('/')
                .slice(0, 4)
                .join('/')
                .replace(/[0-9a-f-]{24,}/gi, 'id'),
          );
        if (bd && r.request().headers()['next-action'] && ctx.stage !== 'sign-in') {
          void r
            .text()
            .then((text) => {
              for (const m of text.matchAll(/"ok":false,"status":(\d+),"code":"([A-Z_]+)"/g))
                ctx.failures.push('relay ' + m[1] + ' ' + m[2]);
            })
            .catch(() => {});
        }
        if (
          r.request().method() === 'POST' &&
          ['/api/session', '/sign-in'].includes(path) &&
          ctx.stage === 'sign-in'
        ) {
          log(label, { authMs: now() - ctx.start, status: r.status() });
        }
        if (r.request().resourceType() === 'document' && path.startsWith('/workspace'))
          log(label, {
            page: ctx.stage,
            elapsed: now() - ctx.start,
            status: r.status(),
            path: path === root ? 'company' : path.replace(/[a-f0-9-]{24,}/gi, 'scope'),
          });
        if (['xhr', 'fetch'].includes(r.request().resourceType())) ctx.requests++;
      });
    }
  await together(async (c) => {
    const { p, bd, origin } = c;
    c.start = now();
    await p.goto(origin + '/sign-in');
    await expect(p.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled({
      timeout: 35000,
    });
    log(c.label, { readyMs: now() - c.start });
    const secret = bd
      ? [
          process.env.BD_PREVIEW_PASSWORD,
          process.env.BD_REVIEWER_PASSWORD,
          process.env.BD_TREASURY_PASSWORD,
          process.env.BD_VOUCHER_PASSWORD,
          process.env.BD_VOUCHER_SECOND_PASSWORD,
        ][c.index]
      : password;
    assert.ok(secret, 'Missing local demo profile');
    await p.getByLabel('Username or email address').fill(c.username);
    await p.getByLabel('Password', { exact: true }).fill(secret);
  });
  await together(async (c) => {
    const { p, origin, root, bd } = c;
    c.start = now();
    c.stage = 'sign-in';
    if (c.staff) {
      // Two Enter presses before React has committed the disabled state.
      await p.locator('form[aria-label="Sign in"]').evaluate((form) => {
        form.requestSubmit();
        form.requestSubmit();
      });
    } else await p.getByRole('button', { name: 'Sign in', exact: true }).click();
    const viaWalkthrough = bd && c.index >= 3;
    const startPath = viaWalkthrough
      ? '/workspace/fefefefe-0000-7000-8001-000000004868/fefefefe-0000-7000-8000-000000004868'
      : root;
    await Promise.race([
      p.waitForURL(origin + startPath, { timeout: 45000, waitUntil: 'commit' }),
      p
        .locator('form [role=alert]')
        .first()
        .waitFor({ timeout: 45000 })
        .then(() => {
          throw Error('sign-in failed');
        }),
    ]);
    c.stage = 'workspace';
    c.demo = p
      .locator('.topbar .env-pill')
      .filter({ hasText: bd ? /BD test company/ : /Local synthetic data/ });
    if (viaWalkthrough) {
      // The server-rendered button can be visible before the walkthrough's
      // client handlers are ready. Wait for the initial dashboard to finish.
      await p.waitForLoadState('load');
      await p.locator('h1:visible').first().waitFor();
      await p.waitForLoadState('networkidle');
      const switcher = p.getByRole('button', { name: 'Company records', exact: true });
      const changed = p.waitForResponse(
        (r) => r.request().method() === 'POST' && !!r.request().headers()['next-action'],
      );
      await switcher.click();
      const switched = await changed;
      log(c.label, { switchMs: now() - c.start, status: switched.status() });
      await p.waitForURL(origin + root, { waitUntil: 'commit' });
    }
    await c.demo.waitFor({ state: 'attached' });
    if (bd) await p.getByRole('button', { name: 'UI walkthrough', exact: true }).waitFor();
    await p.locator('h1:visible').first().waitFor();
    log(c.label, { workspaceMs: now() - c.start, requests: c.requests });
    assert.equal(c.submitted, 1);
  });
  const identity = (p) =>
    p.locator('.topbar .profile .initial + :is(span,a)').first().textContent();
  for (const c of sessions) {
    c.actor = await identity(c.p);
    assert.ok(c.actor?.trim());
  }
  for (const bd of [false, true])
    assert.equal(
      new Set(sessions.filter((c) => c.bd === bd).map((c) => c.actor)).size,
      volume ? (bd ? 5 : 3) : 2,
      'Reviewers and administrators must see distinct identities',
    );
  const flows = [
    ['pay', checkPay],
    ['receive', checkReceive],
  ];
  // In the comparison run keep simultaneous sign-ins and start with receipts.
  // Stagger the six staff refreshes at two-second intervals while both
  // administrators use the same checks, deadlines and failure assertions.
  if (paced) flows.reverse();
  for (const [stage, run] of flows) {
    await together(async (c) => {
      c.start = now();
      c.stage = stage;
      const { p, root, origin } = c;
      if (c.staff) {
        // Reviewer reads overlap with payments in the same company. No approval or posting.
        if (paced)
          await new Promise((resolve) =>
            setTimeout(resolve, 2000 * (c.bd ? 2 + c.index : c.index)),
          );
        for (const visit of [1, 2]) {
          if (paced && visit === 2) await new Promise((resolve) => setTimeout(resolve, 4000));
          await p.goto(origin + root, { waitUntil: 'domcontentloaded' });
          await c.demo.waitFor({ state: 'attached' });
          await p.locator('h1:visible').first().waitFor();
          assert.ok((await identity(p)) === c.actor, 'Reviewer identity changed');
          const calendar = p.locator('nav a[href$="/calendar"]').first();
          if (await calendar.isVisible()) {
            await calendar.click();
            await p.waitForURL(origin + root + '/calendar');
            await p.locator('h1:visible').first().waitFor();
          }
          log(c.label, { visit, stage, ms: now() - c.start });
        }
      } else {
        await p.setViewportSize({ width: 1366, height: 800 });
        await run(c);
      }
      assert.ok((await identity(p)) === c.actor, 'Session identity changed');
      log(c.label, { stage, ms: now() - c.start });
    });
  }
  await together(async (c) => {
    c.stage = 'verify';
    assert.equal(new URL(c.p.url()).pathname.startsWith(c.root), true);
    await c.demo.waitFor({ state: 'attached' });
    assert.equal(c.submitted, 1);
    assert.deepEqual(c.failures, []);
  });
  // Sign out reviewers first. Reload each administrator's workspace to prove
  // that the other user's logout did not invalidate this browser's session.
  const signOut = async (c) => {
    const { p, origin } = c;
    c.stage = 'sign-out';
    await p.getByRole('button', { name: 'Sign out', exact: true }).click();
    await p.waitForURL(origin + '/sign-in');
    await expect(p.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled({
      timeout: 30000,
    });
  };
  await together(async (c) => {
    if (c.staff) await signOut(c);
  });
  await together(async (c) => {
    if (!c.staff) {
      c.stage = 'independent session';
      await c.p.setViewportSize({ width: 1366, height: 800 });
      await c.p.goto(c.origin + c.root, { waitUntil: 'domcontentloaded' });
      await c.demo.waitFor({ state: 'attached' });
      await c.p.locator('h1:visible').first().waitFor();
      assert.equal((await identity(c.p)) === c.actor, true, 'Wrong staff after reviewer logout');
      await signOut(c);
    }
    log(c.label, {
      requests: c.requests,
      signInRequests: c.submitted,
      signedOut: true,
      errors: c.failures,
    });
    assert.deepEqual(c.failures, []);
  });
} finally {
  await browser.close();
}
