'use strict';
const { createRequire } = require('node:module');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const project = path.resolve(__dirname, '../../..');
const { Client } = createRequire(path.join(project, 'packages/database/package.json'))('pg');
const base = 'https://127.0.0.1:54871';
const webBase = 'https://127.0.0.1:4866';
const tenant = '019b0aaa-3000-7000-8000-000000000001';
const company = '019b0aaa-3000-7000-8000-000000000002';
const branch = '019b0aaa-3000-7000-8000-000000000003';
const adminUser = '019b0aaa-3000-7000-8000-000000000004';
const staff = {
  'hq-admin': 'HQ_ADMIN_PASSWORD',
  preparer: 'HQ_PREPARER_PASSWORD',
  checker: 'HQ_CHECKER_PASSWORD',
};
const action = process.argv[2];
assert(
  [
    'Provision',
    'Verify',
    'FinanceOnboard',
    'FinishSetup',
    'CheckExpiry',
    'GrantWorkspace',
    'GrantEntry',
  ].includes(action),
);
const workspaceRole = 'hq_travel_workspace';
const workspacePermissions = [
  'accounting.ledger.read',
  'travel.master.read',
  'travel.reporting.read',
  'travel.ticketing.collect',
  'travel.ticketing.cost',
  'travel.ticketing.read',
  'travel.ticketing.supervise_sales',
];
const workspaceReadPermissions = [...workspacePermissions, 'operations.exceptions.read'].sort();
const entryRole = 'hq_entry_preparer';
const entryPermissions = [
  'accounting.account.create',
  'accounting.account.update',
  'accounting.financial_year.manage',
  'accounting.journal.create',
  'accounting.period.manage',
  'travel.master.manage',
  'travel.ticketing.draft',
];
const installed = path.join(path.dirname(process.env.HQ_CA_FILE), 'initial-admin-subject');

async function json(url, method, headers, body) {
  const origin = /^\/(?:auth\/v1|api\/v1)\//.test(url) ? base : webBase;
  const response = await fetch(origin + url, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    const safeCode =
      typeof problem.code === 'string' && /^[A-Za-z_0-9]{1,80}$/.test(problem.code)
        ? problem.code
        : '';
    throw new Error(
      method + ' ' + url.split('?')[0] + ' returned ' + response.status + ' ' + safeCode,
    );
  }
  return response.json();
}
async function identity(username, jwks) {
  const email = username + '@hq.serimechan.localhost';
  const password = process.env[staff[username]];
  assert(password);
  if (action === 'Provision' && !fs.existsSync(installed)) {
    const admin = {
      apikey: process.env.HQ_SERVICE_KEY,
      Authorization: 'Bearer ' + process.env.HQ_SERVICE_KEY,
    };
    const registry = await json('/auth/v1/admin/users?page=1&per_page=100', 'GET', admin);
    assert(
      registry.users.length < 100,
      'Installation provisioning must target an initial local identity store.',
    );
    const previous = registry.users.find((user) => user.email === email);
    if (!previous)
      await json('/auth/v1/admin/users', 'POST', admin, { email, password, email_confirm: true });
  }
  const session = await json(
    '/auth/v1/token?grant_type=password',
    'POST',
    { apikey: process.env.HQ_PUBLISHABLE },
    { email, password },
  );
  const [header, data, signature] = session.access_token.split('.');
  const meta = JSON.parse(Buffer.from(header, 'base64url'));
  const claims = JSON.parse(Buffer.from(data, 'base64url'));
  assert.equal(meta.alg, 'ES256');
  const publicKey = jwks.keys.find(
    (key) => key.kid === meta.kid && key.kty === 'EC' && key.crv === 'P-256',
  );
  assert(publicKey && !publicKey.d, 'Expected the public ES256 signing key');
  assert(
    crypto.verify(
      'sha256',
      Buffer.from(header + '.' + data),
      {
        key: crypto.createPublicKey({ key: publicKey, format: 'jwk' }),
        dsaEncoding: 'ieee-p1363',
      },
      Buffer.from(signature, 'base64url'),
    ),
    'Invalid identity signature',
  );
  assert.equal(claims.iss, base + '/auth/v1');
  assert.equal(claims.aud, 'authenticated');
  assert.equal(claims.sub, session.user.id);
  assert.equal(session.user.email, email);
  assert(session.user.email_confirmed_at && claims.exp * 1000 > Date.now());
  return { email, subject: claims.sub, token: session.access_token };
}
async function access(db, subject) {
  const { rows } = await db.query(
    "SELECT platform.resolve_user_memberships('supabase',$1) AS access",
    [subject],
  );
  return rows[0].access;
}
function assertHqAdmin(current, { requireReadAccess = false } = {}) {
  assert.equal(current?.user.id, adminUser);
  assert.equal(current.user.isPlatformAdmin, false);
  assert.equal(current.companyMemberships.length, 1);
  assert.equal(current.companyMemberships[0].companyId, company);
  const assignments = current.roleAssignments;
  assert(assignments.every((role) => role.scopeLevel === 'company' && role.companyId === company));
  const workspace = assignments.find((role) => role.roleCode === workspaceRole);
  const entry = assignments.find((role) => role.roleCode === entryRole);
  const expectedRoles = [
    'company_admin',
    ...(workspace ? [workspaceRole] : []),
    ...(entry ? [entryRole] : []),
  ];
  assert.deepEqual(assignments.map((role) => role.roleCode).sort(), expectedRoles.sort());
  if (entry) {
    assert.equal(entry.isSystemRole, false);
    assert.deepEqual([...entry.permissions].sort(), entryPermissions);
  }
  if (workspace) {
    assert.equal(workspace.isSystemRole, false);
    const actual = [...workspace.permissions].sort();
    const expected =
      !requireReadAccess && actual.length === workspacePermissions.length
        ? workspacePermissions
        : workspaceReadPermissions;
    assert.deepEqual(actual, expected);
  }
}
async function provision(db, admin) {
  await db.query('BEGIN');
  try {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('seri-hq-initial-install'))");
    const current = await access(db, admin.subject);
    if (current) {
      assertHqAdmin(current);
    } else {
      const setup = [
        {
          id: company,
          code: 'SERI-MECHAN',
          legalName: 'Seri Mechan Travel',
          baseCurrency: 'MYR',
          timezone: 'Asia/Kuala_Lumpur',
          branches: [{ id: branch, code: 'HQ', name: 'HQ' }],
        },
      ];
      await db.query(
        "SELECT platform.bootstrap_upsert_tenant_hierarchy($1,'seri-mechan','Seri Mechan Travel','Asia/Kuala_Lumpur',$2::jsonb)",
        [tenant, JSON.stringify(setup)],
      );
      await db.query(
        "SELECT platform.bootstrap_upsert_user_access($1,'HQ Administrator',$2,false,'supabase',$3,$4,$5,NULL,'company_admin','company',$6,$7,$8,$9,$10,$11)",
        [
          adminUser,
          admin.email,
          admin.subject,
          tenant,
          company,
          ...Array.from({ length: 6 }, () => crypto.randomUUID()),
        ],
      );
      assertHqAdmin(await access(db, admin.subject));
    }
    await db.query('COMMIT');
  } catch (failure) {
    await db.query('ROLLBACK');
    throw failure;
  }
}
async function main() {
  const database = new Client({
    host: '127.0.0.1',
    port: 54866,
    database: 'seri_hq',
    user: 'erp_migrator',
    password: process.env.HQ_MIGRATOR,
    connectionTimeoutMillis: 6000,
    statement_timeout: 10000,
  });
  await database.connect();
  try {
    const check = await database.query(
      "SELECT current_database() = 'seri_hq' AND session_user = 'erp_migrator' AND NOT rolsuper AND NOT rolbypassrls AS valid FROM pg_roles WHERE rolname=session_user",
    );
    assert.equal(check.rows[0]?.valid, true);
    const keys = await json('/auth/v1/.well-known/jwks.json', 'GET', {});
    const users = {};
    const names = ['GrantWorkspace', 'GrantEntry'].includes(action)
      ? ['hq-admin']
      : Object.keys(staff);
    for (const name of names) {
      users[name] = await identity(name, keys);
      process.stdout.write(name + ' verified with the local identity provider.\n');
    }
    assert.equal(new Set(Object.values(users).map((user) => user.subject)).size, names.length);
    if (fs.existsSync(installed)) {
      assert.equal(
        fs.readFileSync(installed, 'utf8'),
        users['hq-admin'].subject,
        'The initial administrator identity changed. Owner review is required.',
      );
    } else if (action === 'Provision') {
      await provision(database, users['hq-admin']);
      try {
        fs.writeFileSync(installed, users['hq-admin'].subject, { flag: 'wx' });
      } catch (error) {
        if (
          error.code !== 'EEXIST' ||
          fs.readFileSync(installed, 'utf8') !== users['hq-admin'].subject
        )
          throw error;
      }
    }
    assertHqAdmin(await access(database, users['hq-admin'].subject));
    process.stdout.write('Verified company-scoped hq-admin for Seri Mechan Travel.\n');
    if (action === 'GrantWorkspace' || action === 'GrantEntry') {
      assert(fs.existsSync(installed), 'Complete initial owner installation first');
      const entry = action === 'GrantEntry';
      await database.query('BEGIN');
      try {
        await database.query("SELECT pg_advisory_xact_lock(hashtext('seri-hq-initial-install'))");
        assertHqAdmin(await access(database, users['hq-admin'].subject));
        await database.query(
          fs.readFileSync(
            path.join(__dirname, entry ? 'entry-access.sql' : 'workspace-access.sql'),
            'utf8',
          ),
        );
        const updated = await access(database, users['hq-admin'].subject);
        assertHqAdmin(updated, { requireReadAccess: true });
        assert(
          updated.roleAssignments.some(
            (role) => role.roleCode === (entry ? entryRole : workspaceRole),
          ),
        );
        await database.query('COMMIT');
      } catch (error) {
        await database.query('ROLLBACK');
        throw error;
      }
      process.stdout.write(
        entry
          ? 'Verified company-scoped Master Entry, fiscal calendar and draft permissions for hq-admin.\n'
          : 'Verified the HQ-only travel workspace assignment for hq-admin.\n',
      );
      return;
    }
    if (action === 'CheckExpiry') {
      const before = await access(database, users.preparer.subject);
      const [grant] = before.roleAssignments;
      assert.equal(before.user.id, '019b0aaa-3000-7000-8000-000000000005');
      assert.equal(grant.roleCode, 'hq_fy2026_preparer');
      assert.equal(grant.companyId, company);
      await database.query('BEGIN');
      try {
        await database.query("SELECT set_config('app.internal_privileged_tenant_id',$1,true)", [
          tenant,
        ]);
        const result = await database.query(
          "UPDATE platform.role_assignments SET expires_at=clock_timestamp()+interval '2 seconds' WHERE tenant_id=$1 AND company_id=$2 AND user_id=$3 AND id=$4 AND status='active' AND expires_at>clock_timestamp()+interval '5 seconds'",
          [tenant, company, before.user.id, grant.assignmentId],
        );
        assert.equal(result.rowCount, 1);
        await database.query('SELECT pg_sleep(2.1)');
        const expired = await access(database, users.preparer.subject);
        assert(
          !expired.roleAssignments.some((r) => r.assignmentId === grant.assignmentId),
          'Expired setup grant was still effective',
        );
        const peer = await access(database, users.checker.subject);
        assert(
          peer.roleAssignments.some(
            (r) => r.companyId === company && r.roleCode === 'hq_refund_officer',
          ),
        );
      } finally {
        // Isolated verification: the shortened deadline is never committed or visible to other sessions.
        await database.query('ROLLBACK');
      }
      const restored = await access(database, users.preparer.subject);
      assert(restored.roleAssignments.some((r) => r.assignmentId === grant.assignmentId));
      process.stdout.write(
        'Verified real database expiry; checker retained access and the original preparer lease was preserved.\n',
      );
    }
    if (action === 'FinishSetup') {
      assert(fs.existsSync(installed), 'Verify installation owner first');
      const current = await access(database, users.preparer.subject);
      assert.equal(current?.user.id, '019b0aaa-3000-7000-8000-000000000005');
      const grant = current.roleAssignments.find(
        (r) => r.roleCode === 'hq_fy2026_preparer' && r.status === 'active',
      );
      if (grant) {
        assert.deepEqual(
          [grant.tenantId, grant.companyId, grant.scopeLevel, grant.isSystemRole],
          [tenant, company, 'company', false],
        );
        await database.query('BEGIN');
        try {
          await database.query("SELECT pg_advisory_xact_lock(hashtext('seri-hq-initial-install'))");
          await database.query("SELECT set_config('app.internal_privileged_tenant_id',$1,true)", [
            tenant,
          ]);
          const ended = await database.query(
            "UPDATE platform.role_assignments SET status='revoked',revoked_at=now(),updated_at=now() WHERE id=$1 AND tenant_id=$2 AND company_id=$3 AND user_id=$4 AND role_id=$5 AND scope_level='company' AND status='active' AND expires_at IS NOT NULL RETURNING id",
            [
              grant.assignmentId,
              tenant,
              company,
              current.user.id,
              '019b0aaa-3000-7000-8000-000000000011',
            ],
          );
          assert.equal(ended.rowCount, 1);
          await database.query(
            "INSERT INTO audit.security_events(id,tenant_id,company_id,actor_subject,target_type,target_id,action,outcome,correlation_id,reason) VALUES(accounting.journal_uuid_v7(),$1,$2,'database:'||session_user,'role_assignment',$3,'hq.finance.setup-ended','success','ADR-026','Installation owner closed the temporary HQ setup session')",
            [tenant, company, grant.assignmentId],
          );
          await database.query('COMMIT');
        } catch (error) {
          await database.query('ROLLBACK');
          throw error;
        }
      }
      assert(
        !(await access(database, users.preparer.subject)).roleAssignments.some(
          (r) => r.status === 'active',
        ),
      );
      process.stdout.write('Preparer has no effective setup grant.\n');
    }
    if (action === 'FinanceOnboard') {
      assert(fs.existsSync(installed), 'Complete initial owner installation first');
      const plan = JSON.parse(
        fs.readFileSync(
          path.join(project, 'docs/handover/HQ_REPLACEMENT_FINANCE_REVIEW.json'),
          'utf8',
        ),
      );
      assert.deepEqual(
        [plan.target.origin, plan.target.tenantId, plan.target.companyId, plan.target.branchId],
        [base, tenant, company, branch],
      );
      await database.query('BEGIN');
      try {
        await database.query("SELECT pg_advisory_xact_lock(hashtext('seri-hq-initial-install'))");
        await database.query(
          fs.readFileSync(path.join(__dirname, 'finance-onboarding.sql'), 'utf8'),
        );
        const results = [];
        for (const request of plan.accessRequests) {
          const user = users[request.username];
          const { rows } = await database.query(
            'SELECT pg_temp.onboard_hq_staff($1,$2) AS expiry',
            [request.username, user.subject],
          );
          const current = await access(database, user.subject);
          assert.equal(current.user.isPlatformAdmin, false);
          assert.deepEqual(
            current.companyMemberships.map((item) => item.companyId),
            [company],
          );
          assert.equal(current.roleAssignments.length, 1);
          const [grant] = current.roleAssignments;
          assert.equal(grant.companyId, company);
          assert.equal(grant.roleCode, request.role.code);
          assert.equal(grant.isSystemRole, false);
          assert.deepEqual([...grant.permissions].sort(), [...request.role.permissionCodes].sort());
          results.push([request.username, rows[0].expiry?.toISOString() ?? 'ongoing']);
        }
        // The narrowly scoped installer INSERT policies are transaction-private even on error.
        await database.query(
          'DROP POLICY hq_install_role_permissions ON platform.role_permissions',
        );
        await database.query('DROP POLICY hq_install_role ON platform.roles');
        await database.query('COMMIT');
        for (const [name, expiry] of results)
          process.stdout.write(name + ' HQ grant verified; expiry: ' + expiry + '\n');
      } catch (error) {
        await database.query('ROLLBACK');
        throw error;
      }
    }
    for (const name of ['preparer', 'checker']) {
      const membership = await access(database, users[name].subject);
      const companyRoles = (membership?.roleAssignments ?? []).filter(
        (item) => item.companyId === company,
      );
      process.stdout.write(name + ' has ' + companyRoles.length + ' active HQ role assignments.\n');
    }
    if (action === 'Verify') {
      const ready = await json('/api/v1/health/ready', 'GET', {});
      assert.equal(ready.status, 'ready');
      assert.equal(ready.checks.database.status, 'up');
      const permissions = await json('/api/v1/me/permissions', 'GET', {
        Authorization: 'Bearer ' + users['hq-admin'].token,
        'x-tenant-id': tenant,
        'x-company-id': company,
      });
      assert.equal(permissions.activeScope.companyId, company);
      const hasTravelWorkspace = permissions.roles.includes(workspaceRole);
      const hasEntryAccess = permissions.roles.includes(entryRole);
      const expectedRoles = [
        'company_admin',
        ...(hasTravelWorkspace ? [workspaceRole] : []),
        ...(hasEntryAccess ? [entryRole] : []),
      ];
      assert.deepEqual([...permissions.roles].sort(), expectedRoles.sort());
      if (hasEntryAccess) {
        assert(
          entryPermissions.every((permission) => permissions.permissions.includes(permission)),
        );
        for (const capability of [
          'accounting.configuration.approve',
          'accounting.journal.approve',
          'accounting.journal.post',
          'travel.ticketing.approve',
          'travel.ticketing.post',
        ]) {
          assert(!permissions.permissions.includes(capability));
        }
        process.stdout.write(
          'Verified live entry permissions and separate approval and posting rights.\n',
        );
      }
      if (hasTravelWorkspace) {
        assert(
          workspacePermissions.every((permission) => permissions.permissions.includes(permission)),
        );
        for (const capability of [
          'travel.ticketing.approve',
          'travel.ticketing.post',
          'accounting.journal.post',
        ]) {
          assert(!permissions.permissions.includes(capability));
        }
      }
      assert(permissions.permissions.includes('identity.role.assign'));
      const review = JSON.parse(
        fs.readFileSync(
          path.join(project, 'docs/handover/HQ_REPLACEMENT_FINANCE_REVIEW.json'),
          'utf8',
        ),
      );
      assert.equal(review.target.origin, base);
      assert.equal(review.target.companyId, company);
      assert.equal(review.target.tenantId, tenant);
      const adminHeaders = {
        Authorization: 'Bearer ' + users['hq-admin'].token,
        'x-tenant-id': tenant,
        'x-company-id': company,
      };
      const catalogue = await json('/api/v1/roles', 'GET', adminHeaders);
      const directory = await json('/api/v1/users?page=1&limit=50', 'GET', adminHeaders);
      process.stdout.write(
        'Visible staff in HQ directory: ' +
          directory.pagination.total +
          '. Catalogue: ' +
          catalogue.items.length +
          ' roles.\n',
      );
      for (const request of review.accessRequests) {
        const wanted = request.role.permissionCodes;
        const eligible = catalogue.items.filter(
          (role) =>
            role.status === 'active' &&
            role.scopeLevel === 'company' &&
            role.permissions.length === wanted.length &&
            wanted.every((code) => role.permissions.includes(code)),
        );
        const missing = wanted.filter((code) => !permissions.permissions.includes(code));
        process.stdout.write(
          request.username +
            ': exact role matches ' +
            eligible.length +
            '; permissions hq-admin cannot delegate: ' +
            (missing.join(', ') || 'none') +
            '.\n',
        );
      }
      const standardOfficer = catalogue.items.find(
        (role) => role.code === 'approving_officer' && role.isSystem,
      );
      assert(standardOfficer);
      process.stdout.write(
        'Built-in Approving Officer includes ledger access: ' +
          standardOfficer.permissions.includes('accounting.ledger.read') +
          '.\n',
      );
      const checkerHeaders = { ...adminHeaders, Authorization: 'Bearer ' + users.checker.token };
      const checkerAccess = await access(database, users.checker.subject);
      const hasOfficer = checkerAccess?.roleAssignments.some(
        (r) => r.roleCode === 'hq_refund_officer',
      );
      if (hasOfficer) {
        const actual = await json('/api/v1/me/permissions', 'GET', checkerHeaders);
        assert.deepEqual(actual.roles, ['hq_refund_officer']);
        assert.deepEqual(
          [...actual.permissions].sort(),
          [...review.accessRequests[1].role.permissionCodes].sort(),
        );
        const foreign = await fetch(base + '/api/v1/me/permissions', {
          headers: { ...checkerHeaders, 'x-company-id': '019b0aaa-3000-7000-8000-000000000099' },
          redirect: 'error',
        });
        await foreign.body?.cancel();
        assert.equal(foreign.status, 403);
        const settings = await json(
          '/api/v1/accounting/configuration/refund-policy',
          'GET',
          checkerHeaders,
        );
        assert(Array.isArray(settings.versions));
        process.stdout.write(
          'Checker Settings read succeeded. Foreign company denied. Refund posting versions: ' +
            settings.versions.length +
            '.\n',
        );
        // Empty bodies cannot approve a version. The setup lease can expire before permission checks.
        const preparerAccess = await access(database, users.preparer.subject);
        const preparerHasGrant = preparerAccess?.roleAssignments.some(
          (r) => r.roleCode === 'hq_fy2026_preparer',
        );
        for (const [headers, endpoint, expected] of [
          [
            checkerHeaders,
            'accounting/configuration/refund-policy/officer-approval',
            'MFA_ASSURANCE_REQUIRED',
          ],
          [checkerHeaders, 'accounting/configuration/approve', 'INSUFFICIENT_PERMISSIONS'],
          [
            { ...adminHeaders, Authorization: 'Bearer ' + users.preparer.token },
            'accounting/configuration/refund-policy/officer-approval',
            preparerHasGrant ? 'INSUFFICIENT_PERMISSIONS' : 'BRANCH_SCOPE_REQUIRED',
          ],
        ]) {
          const denial = await fetch(base + '/api/v1/' + endpoint, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: '{}',
            redirect: 'error',
          });
          const problem = await denial.json();
          assert.equal(denial.status, 403);
          assert.equal(problem.code, expected);
        }
        process.stdout.write(
          'Dedicated refund approval requires checker MFA; general approval and preparer approval denied.\n',
        );
      }
      for (const [label, endpoint] of [
        ['finance rule review', 'travel/ticketing/refunds/rule/finance-review'],
        ['ticket refund options', 'travel/ticketing/refunds/options'],
        ['ledger journals', 'accounting/ledger/journals?from=2026-01-01&to=2026-12-31'],
      ]) {
        const result = await fetch(base + '/api/v1/' + endpoint, {
          headers: checkerHeaders,
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
        });
        await result.body?.cancel();
        if (label !== 'finance rule review')
          assert.equal(result.status, 403, 'Checker unexpectedly accessed ' + label);
        else
          assert.equal(
            result.status,
            hasOfficer ? 200 : 403,
            'Unexpected commercial refund review access',
          );
        process.stdout.write('checker GET ' + label + ': HTTP ' + result.status + '\n');
      }
      const localHeaders = {
        'content-type': 'application/json',
        origin: webBase,
        'x-erp-action': 'same-origin',
      };
      for (const name of hasOfficer ? ['hq-admin', 'preparer', 'checker'] : ['hq-admin']) {
        const login = await fetch(webBase + '/api/session', {
          method: 'POST',
          headers: localHeaders,
          redirect: 'error',
          body: JSON.stringify({
            action: 'signin',
            username: name,
            password: process.env[staff[name]],
          }),
          signal: AbortSignal.timeout(30000),
        });
        assert.equal(login.status, 200, name + ' username sign-in failed');
        const session = await login.json();
        assert(typeof session.generation === 'string' && !Object.hasOwn(session, 'access_token'));
        const cookie = login.headers
          .getSetCookie()
          .map((h) => h.split(';')[0])
          .join('; ');
        const headers = { ...localHeaders, cookie, 'x-workspace-session': session.generation };
        try {
          if (name === 'hq-admin' && hasTravelWorkspace) {
            const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(
              new Date(),
            );
            const scope = { tenant, company };
            async function readWorkspace(route, filter = {}) {
              const query = new URLSearchParams({ ...scope, ...filter });
              return json('/api/erp/' + route + '?' + query, 'GET', headers);
            }
            const travel = 'travel/ticketing';
            const [dashboard, summary] = await Promise.all([
              readWorkspace(travel + '/reports/dashboard', {
                asOf: day,
                from: day.slice(0, 4) + '-01-01',
                to: day,
              }),
              readWorkspace(travel + '/reports/ticket-issuance', { date: day }),
              readWorkspace(travel + '/documents', { kind: 'sale' }),
              readWorkspace(travel + '/collection-sources'),
              readWorkspace(travel + '/refunds/options'),
              readWorkspace(travel + '/lookups'),
              readWorkspace(travel + '/masters', { kind: 'carrier' }),
              readWorkspace('accounting/accounts'),
              readWorkspace('accounting/financial-years'),
              readWorkspace('assets/register'),
            ]);
            const views = [
              readWorkspace('accounting/journal-workflows', { status: 'submitted', limit: '25' }),
              readWorkspace('integrations/bsp/settings'),
            ];
            if (permissions.permissions.includes('operations.exceptions.read')) {
              views.push(readWorkspace('operations/exceptions/summary'));
            }
            await Promise.all(views);
            process.stdout.write(
              'HQ walkthrough verified: submitted journal register and BSP settings.\n',
            );
            assert.equal(dashboard.companyId, company);
            assert.equal(summary.date, day);
            assert(summary.branches.some((item) => item.id === branch && item.code === 'HQ'));
            assert(Array.isArray(dashboard.due));
            for (const period of ['weekly', 'monthly', 'yearly']) {
              const data = dashboard.salesInsights[period];
              assert([data.buckets, data.agents, data.staff, data.airlines].every(Array.isArray));
            }
            process.stdout.write(
              'HQ web verified: Ticketing, Master Entry, all chart periods, Ticket Summary and Due List. Current issued tickets: ' +
                summary.total +
                '; due rows: ' +
                dashboard.due.length +
                '.\n',
            );
          }
          if (name === 'checker') {
            const query = '?tenant=' + tenant + '&company=' + company;
            await json(
              '/api/erp/travel/ticketing/refunds/rule/finance-review' + query,
              'GET',
              headers,
            );
            const gate = await fetch(
              webBase + '/api/erp/accounting/configuration/refund-policy/officer-approval' + query,
              {
                method: 'POST',
                headers,
                body: '{}',
                redirect: 'error',
                signal: AbortSignal.timeout(15000),
              },
            );
            assert.equal(
              gate.status,
              403,
              'Settings refund approval did not reach the API MFA guard',
            );
            assert.equal((await gate.json()).code, 'MFA_ASSURANCE_REQUIRED');
          }
        } finally {
          await json('/api/session', 'POST', headers, { action: 'logout' });
        }
        process.stdout.write(
          'Verified web username and closed verification session: ' + name + '\n',
        );
      }
      const years = await json('/api/v1/accounting/financial-years', 'GET', {
        Authorization: 'Bearer ' + users['hq-admin'].token,
        'x-tenant-id': tenant,
        'x-company-id': company,
      });
      process.stdout.write(
        'Verified web username sign-in, company-scoped API permissions and ' +
          years.items.length +
          ' fiscal years.\n',
      );
    }
  } finally {
    await database.end();
  }
}
main().catch((error) => {
  const message = String(error.message)
    .replace(/(postgres(?:ql)?:\/\/)[^ ]+/gi, '[redacted]')
    .replace(/eyJ[\w.-]{12,}/g, '[redacted]');
  process.stderr.write('Candidate ' + action + ' stopped: ' + message + '\n');
  process.exitCode = 1;
});
