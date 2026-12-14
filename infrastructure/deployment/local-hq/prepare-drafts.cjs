'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const { createInterface } = require('node:readline/promises');
const { Writable } = require('node:stream');
const { randomUUID } = require('node:crypto');
const root = path.resolve(__dirname, '../../..');
const { createClient } = createRequire(path.join(root, 'apps/web/package.json'))(
  '@supabase/supabase-js',
);
const plan = JSON.parse(
  fs.readFileSync(path.join(root, 'docs/handover/HQ_REPLACEMENT_FINANCE_REVIEW.json')),
);
const base = 'https://127.0.0.1:54871';
const tenant = '019b0aaa-3000-7000-8000-000000000001';
const company = '019b0aaa-3000-7000-8000-000000000002';
const email = 'preparer@hq.serimechan.localhost';
assert.deepEqual(
  [plan.target.origin, plan.target.tenantId, plan.target.companyId],
  [base, tenant, company],
);
assert.deepEqual(
  [plan.fiscalYear.code, plan.fiscalYear.startDate, plan.fiscalYear.endDate],
  ['FY2026', '2026-01-01', '2026-12-31'],
);
assert.deepEqual(plan.monthlyPeriods, {
  strategy: 'monthly',
  initialStatus: 'draft',
  includeAdjustmentPeriod: false,
});
assert.equal(plan.refundCommercialDraft.effectiveFrom, null);

async function prompt(message, button, code = false, key) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY)
    throw new Error('Open Prepare-HQ-Drafts.cmd on your Windows desktop for private verification.');
  process.stderr.write('\n' + message + '\n');
  if (key) process.stderr.write('Your private setup key: ' + key + '\n');
  process.stderr.write(
    code ? 'Authenticator code (hidden): ' : button + '? Type YES to continue: ',
  );
  const silent = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const input = createInterface({
    input: process.stdin,
    output: code ? silent : process.stdout,
    terminal: true,
  });
  try {
    const value = (await input.question('', { signal: AbortSignal.timeout(600000) })).trim();
    if (code) {
      process.stderr.write('\n');
      return value;
    }
    if (value.toUpperCase() !== 'YES') throw new Error('Preparer cancelled.');
    return 'confirmed';
  } finally {
    input.close();
    silent.end();
    if (key) process.stderr.write('\x1b[2J\x1b[3J\x1b[H');
  }
}
async function run() {
  const client = createClient(base, process.env.HQ_PUBLISHABLE, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: {
      fetch: (input, options) =>
        fetch(input, { ...options, redirect: 'error', signal: AbortSignal.timeout(30000) }),
    },
  });
  let enrollment;
  try {
    assert.equal(
      await prompt(
        'Continue only if you are the HQ preparer. Sign in and verify your own authenticator to save FY2026, twelve draft periods and the refund proposal. First-time users will set up their authenticator.',
        'Sign in and set up or verify my authenticator',
      ),
      'confirmed',
    );
    const signIn = () =>
      client.auth.signInWithPassword({ email, password: process.env.HQ_PREPARER_PASSWORD });
    let signed = await signIn();
    for (
      let attempt = 0;
      attempt < 2 && [502, 503, 504].includes(signed.error?.status);
      attempt++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      signed = await signIn();
    }
    if (signed.error || signed.data.user?.email !== email)
      throw new Error(
        'Preparer sign-in failed (HTTP ' + (signed.error?.status ?? 'unavailable') + ').',
      );
    const subject = signed.data.user.id;
    let token = signed.data.session.access_token;
    async function api(route, method = 'GET', body) {
      const response = await fetch(base + '/api/v1/' + route, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
        headers: {
          Authorization: 'Bearer ' + token,
          'x-tenant-id': tenant,
          'x-company-id': company,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) {
        const problem = await response.json().catch(() => ({}));
        const code = /^[A-Z0-9_]+$/.test(problem.code) ? problem.code : 'REQUEST_FAILED';
        throw new Error(method + ' ' + route + ' returned HTTP ' + response.status + ' ' + code);
      }
      return response.json();
    }
    const capabilities = await api('me/permissions');
    assert.equal(capabilities.activeScope.companyId, company);
    assert.deepEqual(
      capabilities.roles,
      ['hq_fy2026_preparer'],
      'The HQ setup grant is unavailable or expired.',
    );
    assert.deepEqual(
      [...capabilities.permissions].sort(),
      [...plan.accessRequests[0].role.permissionCodes].sort(),
    );
    const factors = await client.auth.mfa.listFactors();
    if (factors.error) throw new Error('Could not read your authenticators.');
    const known = factors.data.totp;
    if (known.length > 1)
      throw new Error('Multiple authenticators are enrolled. Use the app to select your factor.');
    // The preparer has confirmed the scope in the local sign-in dialog.
    let id = known[0]?.id,
      key;
    if (!id) {
      const added = await client.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: 'Seri Mechan HQ ' + randomUUID().slice(0, 8),
      });
      if (added.error) throw new Error('Authenticator enrollment failed.');
      id = added.data.id;
      enrollment = id;
      key = added.data.totp.secret;
    }
    const code = await prompt(
      key
        ? 'In your own authenticator, add Seri Mechan HQ using the setup key below. Enter its six-digit code to verify and save the drafts.'
        : 'Enter the six-digit code from your own HQ authenticator to verify and save the drafts.',
      'Verify and save drafts',
      true,
      key,
    );
    assert(/^\d{6}$/.test(code), 'A six-digit authenticator code is required.');
    const verified = await client.auth.mfa.challengeAndVerify({ factorId: id, code });
    if (verified.error) throw new Error('Authenticator verification failed.');
    enrollment = undefined;
    token = verified.data.access_token;
    const who = await client.auth.getUser(token);
    assert.equal(who.data.user?.id, subject);
    const permissions = await api('me/permissions');
    assert.equal(permissions.mfaLevel, 'aal2');
    assert.deepEqual(permissions.roles, ['hq_fy2026_preparer']);
    const years = 'accounting/financial-years';
    const rules = 'travel/ticketing/refunds/rule';
    const rule = await api(rules + '/finance-review');
    if (rule.proposal)
      assert.deepEqual(
        rule.proposal,
        plan.refundCommercialDraft,
        'Finance already has a different proposal.',
      );
    const existing = await api(years);
    assert(existing.items.length <= 1, 'The replacement calendar requires finance review.');
    const year = existing.items[0] ?? (await api(years, 'POST', plan.fiscalYear));
    for (const [key, value] of Object.entries(plan.fiscalYear)) assert.deepEqual(year[key], value);
    assert.equal(year.status, 'draft');
    const calendar = years + '/' + year.id;
    let periods = await api(calendar + '/periods');
    if (!periods.items.length) {
      await api(calendar + '/generate-periods', 'POST', plan.monthlyPeriods);
      periods = await api(calendar + '/periods');
    }
    assert.equal(periods.items.length, 12);
    for (const p of periods.items) {
      assert.equal(p.status, 'draft');
      assert.equal(p.periodType, 'ordinary');
      assert.equal(p.financialYearId, year.id);
    }
    assert.deepEqual(
      periods.items.map((p) => p.startDate).sort(),
      Array.from({ length: 12 }, (_, i) => '2026-' + String(i + 1).padStart(2, '0') + '-01'),
    );
    if (!rule.proposal)
      await api(rules, 'PATCH', {
        expectedVersion: 0,
        operationId: '019b0aaa-3000-7000-8200-000000000001',
        proposal: plan.refundCommercialDraft,
      });
    const saved = await api(rules + '/finance-review');
    assert.deepEqual(saved.proposal, plan.refundCommercialDraft);
    process.stdout.write(
      'Verified FY2026, twelve draft periods and commercial refund proposal revision ' +
        saved.version +
        '.\n',
    );
  } finally {
    if (enrollment) await client.auth.mfa.unenroll({ factorId: enrollment });
    await client.auth.signOut({ scope: 'local' });
  }
}
run().catch((e) => {
  process.stderr.write(String(e.message) + '\n');
  process.exitCode = 1;
});
