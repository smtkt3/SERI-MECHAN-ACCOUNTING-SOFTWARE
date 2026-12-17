const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const origin = 'https://127.0.0.1:54887';
const tenant = '019b4a00-0faa-7000-8000-000000004868',
  company = '019b4a00-0faa-7000-8001-000000004868';
const relay = process.env.BD_RELAY;
async function test() {
  const api = (path, headers = {}) =>
    fetch(origin + '/api/v1/' + path, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(9000),
    });
  assert.equal((await api('health/ready')).status, 404);
  const gateway = { 'x-private-relay': relay };
  assert.equal((await api('health/ready', gateway)).status, 200);
  assert.equal((await api('me/companies', gateway)).status, 401);
  const login = await fetch(origin + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: process.env.HQ_PUBLISHABLE, 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'bd-admin@bd.serimechan.localhost',
      password: process.env.HQ_ADMIN_PASSWORD,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  assert.equal(login.status, 200);
  const session = await login.json();
  assert(session.access_token);
  const headers = { ...gateway, authorization: 'Bearer ' + session.access_token };
  const read = async (path, opts) => {
    const result = await api(path, opts);
    if (!result.ok) {
      const err = await result.json().catch(() => ({}));
      throw Error(path.split('?')[0] + ' ' + result.status + ' ' + String(err.code));
    }
    return result.json();
  };
  const companies = await read('me/companies', headers);
  assert.equal(companies.items.length, 1);
  const co = companies.items[0];
  assert(
    co.tenantId === tenant &&
      co.id === company &&
      co.baseCurrency === 'BDT' &&
      co.status === 'active',
  );
  const scope = { ...headers, 'x-tenant-id': tenant, 'x-company-id': company };
  const caps = await read('me/permissions', scope);
  assert.deepEqual(caps.companyLocale, {
    edition: 'BD',
    baseCurrency: 'BDT',
    timezone: 'Asia/Dhaka',
  });
  const deniedWrite = await fetch(origin + '/api/v1/travel/ticketing/masters', {
    method: 'POST',
    headers: { ...scope, 'content-type': 'application/json' },
    body: '{}',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  assert.equal(deniedWrite.status, 403);
  assert.equal((await deniedWrite.json()).code, 'EDITION_ACCESS_DENIED');
  const spoofed = await read('me/permissions', { ...scope, 'x-company-edition': 'MY' });
  assert.deepEqual(spoofed.companyLocale, caps.companyLocale);
  const {
    effective,
    role: administratorRole,
  } = require('../../../../infrastructure/deployment/bangladesh/administrator.cjs');
  const admin = caps.roles.includes(administratorRole);
  if (admin) assert(caps.roles.includes('company_admin'));
  if (process.env.BD_TEST_PROFILE !== 'development') assert(!admin);
  assert.deepEqual(
    [...caps.permissions].sort(),
    admin
      ? effective
      : [
          'accounting.account.read',
          'accounting.journal.create',
          'accounting.ledger.read',
          'accounting.posting_config.manage',
          'payroll.run.prepare',
          'platform.branch.read',
          'platform.company.read',
          'travel.master.manage',
          'travel.master.read',
          'travel.reporting.read',
          'travel.ticketing.cost',
          'travel.ticketing.draft',
          'travel.ticketing.read',
        ],
  );
  if (process.argv[2] === 'Verify') {
    const records = { ...scope, 'x-bd-mode': 'records' };
    if (admin) {
      const tenantHeaders = { ...headers, 'x-tenant-id': tenant, 'x-bd-mode': 'records' };
      const templates = await read('me/permissions', tenantHeaders);
      assert.equal(templates.activeScope.scopeLevel, 'tenant');
      assert.equal(templates.activeScope.tenantId, tenant);
      assert.equal(templates.activeScope.companyId, null);
      assert(
        templates.permissions.includes('identity.role.create') &&
          templates.permissions.includes('identity.role.update'),
      );
      assert.equal((await api('accounting/ledger/journals', tenantHeaders)).status, 403);
    }
    const setup = await read('accounting/service-vouchers?view=setup', records);
    const ids = new Set([session.user.id]);
    for (const index of [1, 2]) {
      const res = await fetch(origin + '/auth/v1/token?grant_type=password', {
        method: 'POST',
        headers: { apikey: process.env.HQ_PUBLISHABLE, 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'bd-voucher-reviewer-' + index + '@bd.serimechan.localhost',
          password: process.env['BD_VOUCHER_REVIEWER_' + index + '_PASSWORD'],
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      assert.equal(res.status, 200);
      const reviewer = await res.json();
      ids.add(reviewer.user.id);
      const auth = { ...records, authorization: 'Bearer ' + reviewer.access_token };
      const access = await read('me/permissions', auth);
      assert.deepEqual(access.activeScope, caps.activeScope);
      if (admin) {
        assert.equal(
          (
            await api('me/permissions', {
              ...headers,
              'x-tenant-id': tenant,
              'x-bd-mode': 'records',
              authorization: auth.authorization,
            })
          ).status,
          403,
        );
      }
      assert.deepEqual([...access.permissions].sort(), [
        'accounting.journal.approve',
        'accounting.journal.post',
        'accounting.ledger.read',
        'platform.company.read',
      ]);
      assert(setup.reviewers.some((r) => r.name === 'BD Voucher Reviewer ' + index));
      assert.equal((await api('accounting/service-vouchers?view=setup', auth)).status, 403);
      await read('accounting/payment-approvals', auth);
    }
    assert.equal(ids.size, 3);
    for (const code of ['1121', '1122', '1261', '2261', '2262', '4261', '5261']) {
      assert(setup.accounts.some((a) => a.code === code));
    }
    process.stdout.write(
      'Verified BD administrator with ' +
        caps.permissions.length +
        ' permissions. Two distinct reviewers have no backdating rights.\n',
    );
  }
  const payroll = await read('business/payroll?tab=settings', { ...scope, 'x-bd-mode': 'records' });
  assert.equal(payroll.country, 'BD');
  assert.equal(payroll.currency, 'BDT');
  assert.equal(payroll.canPrepare, true);
  assert(payroll.accounts?.some(({ code }) => code === '2198'));
  assert.equal((await api('business/payroll', scope)).status, 403);
  const deniedPayrollWrite = await fetch(origin + '/api/v1/business/payroll/employees', {
    method: 'POST',
    headers: { ...scope, 'x-bd-mode': 'records', 'content-type': 'application/json' },
    body: '{}',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (caps.authenticator?.mode === 'off') {
    assert(admin && process.env.BD_TEST_PROFILE === 'development');
    assert.equal(caps.mfaLevel, 'aal1');
    assert.equal(caps.authenticator.localTransactionTest, true);
    assert.equal(caps.authenticator.installationAdministrator, true);
    // Password-only sessions reach input validation. Never send an employee.
    assert.equal(deniedPayrollWrite.status, 422);
    assert.equal((await deniedPayrollWrite.json()).code, 'VALIDATION_ERROR');
    assert(caps.authenticator.version < 2147483647);
    const stale = await fetch(origin + '/api/v1/workspace-authenticator', {
      method: 'PATCH',
      headers: { ...scope, 'x-bd-mode': 'records', 'content-type': 'application/json' },
      body: JSON.stringify({
        version: 2147483647,
        mode: 'off',
        verifyDraftPeriods: false,
        reason: 'Readiness test of stale policy protection',
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, 'AUTHENTICATOR_POLICY_CONFLICT');
    process.stdout.write('Password-only payroll validation and stale policy protection passed.\n');
  } else {
    assert.equal(deniedPayrollWrite.status, 403);
  }
  const ticket = 'travel/ticketing/';
  for (const bad of [
    { ...scope, 'x-company-id': randomUUID() },
    { ...scope, 'x-tenant-id': randomUUID() },
    headers,
  ]) {
    const denied = await api(ticket + 'lookups', bad);
    assert([400, 403, 404, 422].includes(denied.status));
  }
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Dhaka' }).format(new Date());
  const date = '?from=' + today.slice(0, 4) + '-01-01&to=' + today + '&asOf=' + today;
  const data = await read(ticket + 'reports/dashboard' + date, scope);
  assert.equal(data.currency, 'BDT');
  assert.equal(data.companyId, company);
  process.stdout.write('Scoped BDT dashboard fields ' + Object.keys(data).join(', ') + '\n');
  assert.equal((await read(ticket + 'lookups', scope)).currency, 'BDT');
  assert.equal((await read(ticket + 'reports/ticket-issuance?date=' + today, scope)).date, today);
  for (const kind of ['carrier', 'hotel', 'route', 'sector']) {
    assert(
      Array.isArray(await read(ticket + 'masters?kind=' + kind + '&includeInactive=true', scope)),
    );
  }
  process.stdout.write(
    'Private relay, readiness, login, permissions, negative scope checks and reports passed.\n',
  );
  if (process.argv[2] === 'Measure') {
    // Bounded warm reads only. Include TLS, authorization and JSON decoding.
    const samples = [];
    for (let round = 0; round < 6; round++) {
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          const started = performance.now();
          const result = await read(ticket + 'reports/dashboard' + date, {
            ...scope,
            'x-bd-mode': 'records',
          });
          samples.push(Math.round(performance.now() - started));
          assert.equal(result.companyId, company);
          assert.equal(result.currency, 'BDT');
          assert.equal(result.asOf, today);
        }),
      );
    }
    samples.sort((a, b) => a - b);
    const percentile = (p) => samples[Math.ceil((p * samples.length) / 100) - 1];
    process.stdout.write(
      JSON.stringify({
        warmDashboardReads: samples.length,
        concurrency: 4,
        p50Ms: percentile(50),
        p95Ms: percentile(95),
        maxMs: samples.at(-1),
      }) + '\n',
    );
  }
  if (process.argv[2] === 'TestUI') await require('./ui-browser.cjs')();
  if (process.argv[2] === 'Test') await require('./browser.cjs')();
  const { Client } = require('pg');
  const db = new Client({
    host: '127.0.0.1',
    port: 54886,
    database: 'seri_bd_development',
    user: 'erp_migrator',
    password: process.env.HQ_MIGRATOR,
    connectionTimeoutMillis: 5000,
    statement_timeout: 7000,
    query_timeout: 8000,
  });
  await db.connect();
  try {
    await db.query('BEGIN READ ONLY');
    const identity = (
      await db.query("select platform.resolve_user_memberships('supabase',$1) as auth", [
        session.user.id,
      ])
    ).rows[0].auth;
    if (admin) {
      const {
        validateAdmin,
      } = require('../../../../infrastructure/deployment/bangladesh/administrator.cjs');
      validateAdmin(identity, tenant, company, true);
    }
    await db.query(
      "select set_config('app.current_scope_level','company',true),set_config('app.current_tenant_id',$1,true),set_config('app.current_company_id',$2,true),set_config('app.current_actor_id',$3,true)",
      [tenant, company, identity.user.id],
    );
    const counts = (
      await db.query(
        "select accounting.journal_company_scope($1,$2) as scoped,(select count(*) from accounting.journal_entries where tenant_id=$1 and company_id=$2 and source_module <> 'payroll') as other_journals,(select count(*) from accounting.journal_entries where tenant_id=$1 and company_id=$2 and source_module = 'payroll') as payroll_journals,(select count(*) from travel.ticket_documents where tenant_id=$1 and company_id=$2) as documents,(select count(*) from travel.ticket_master_entries where tenant_id=$1 and company_id=$2) as catalog,(select count(*) from travel.ticket_parties where tenant_id=$1 and company_id=$2) as parties",
        [tenant, company],
      )
    ).rows[0];
    assert(counts.scoped);
    assert.equal(counts.other_journals, '0');
    assert.equal(counts.documents, '0');
    process.stdout.write(JSON.stringify(counts) + '\n');
    await db.query('COMMIT');
  } finally {
    await db.end();
  }
}
test().catch((e) => {
  process.stderr.write(
    e.name +
      ' ' +
      e.message.slice(0, 165) +
      ' ' +
      (e.stack?.match(/(?:check|browser|directory)\.cjs:\d+/)?.[0] ?? '') +
      '\n',
  );
  process.exitCode = 1;
});
