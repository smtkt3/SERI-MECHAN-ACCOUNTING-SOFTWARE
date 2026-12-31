// Deliberately limited to the local BD development cluster. No hosted mode.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { Client } = require('pg');
const { configurePayrollTestLedger } = require('./payroll-setup.cjs');
const { configureVoucherAccounts } = require('./voucher-setup.cjs');
const { installAdmin, role: workspaceRole, validateAdmin } = require('./administrator.cjs');
const tenant = '019b4a00-0faa-7000-8000-000000004868';
const company = '019b4a00-0faa-7000-8001-000000004868';
const branch = '019b4a00-0faa-7000-8002-000000004868';
const commonPermissions = [
  'platform.company.read',
  'platform.branch.read',
  'travel.reporting.read',
];
const directoryPermissions = [
  ...commonPermissions,
  'travel.master.read',
  'travel.master.manage',
  'travel.ticketing.read',
];
const staff = [
  {
    username: 'bd-admin',
    name: 'Bangladesh Administrator',
    role: 'subscriber_operations',
    password: process.env.HQ_ADMIN_PASSWORD,
    permissions: [
      ...directoryPermissions,
      'payroll.run.prepare',
      'accounting.posting_config.manage',
      'accounting.journal.create',
      'accounting.ledger.read',
      'accounting.account.read',
      'travel.ticketing.cost',
      'travel.ticketing.draft',
    ],
  },
  ...[1, 2].map((index) => ({
    username: 'bd-voucher-reviewer-' + index,
    name: 'BD Voucher Reviewer ' + index,
    role: 'bd_voucher_reviewer',
    password: process.env['BD_VOUCHER_REVIEWER_' + index + '_PASSWORD'],
    permissions: [
      'platform.company.read',
      'accounting.ledger.read',
      'accounting.journal.approve',
      'accounting.journal.post',
    ],
  })),
  {
    username: 'bd-payroll-reviewer',
    name: 'BD Payroll Reviewer',
    role: 'approving_officer',
    password: process.env.HQ_CHECKER_PASSWORD,
    payrollPermission: 'payroll.run.approve',
  },
  {
    username: 'bd-payroll-treasury',
    name: 'BD Payroll Treasury',
    role: 'treasury_officer',
    password: process.env.BD_PAYROLL_TREASURY_PASSWORD,
    payrollPermission: 'payroll.run.release',
  },
].map((entry) => ({ ...entry, email: entry.username + '@bd.serimechan.localhost' }));
function uuid() {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = (bytes[6] & 15) | 112;
  bytes[8] = (bytes[8] & 63) | 128;
  return bytes.toString('hex').replace(/(.{8})(.{4})(.{4})(.{4})(.*)/, '$1-$2-$3-$4-$5');
}
async function run() {
  const secondSource = process.argv[2] === 'SecondSourceSetup';
  const postingSetup = process.argv[2] === 'PostingSetup' || secondSource;
  const passwordTest = process.argv[2] === 'PasswordTestSetup';
  const adminOnly = process.argv[2] === 'AdminSetup' || postingSetup || passwordTest;
  const { HQ_SERVICE_KEY: key, HQ_MIGRATOR: password, HQ_RUNTIME: runtimePassword } = process.env;
  assert(
    key &&
      (adminOnly || staff.every((entry) => entry.password)) &&
      password &&
      runtimePassword &&
      process.env.NODE_ENV !== 'production' &&
      process.env.NODE_ENV !== 'staging',
  );
  const database = {
    host: '127.0.0.1',
    port: 54886,
    database: 'seri_bd_development',
    connectionTimeoutMillis: 5000,
    statement_timeout: 12000,
    query_timeout: 15000,
  };
  const db = new Client({ ...database, user: 'erp_migrator', password });
  await db.connect();
  try {
    assert.equal(
      (
        await db.query(
          "SELECT current_database()='seri_bd_development' AND session_user='erp_migrator' AND NOT rolsuper AND NOT rolbypassrls AS ok FROM pg_roles WHERE rolname=session_user",
        )
      ).rows[0].ok,
      true,
    );
    const headers = {
      apikey: key,
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
    };
    const url = 'https://127.0.0.1:54887/auth/v1/admin/users';
    const auth = await fetch(url, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    assert.equal(auth.status, 200);
    const { users } = await auth.json();
    if (adminOnly) {
      const matches = users.filter((user) => user.email === staff[0].email);
      assert(matches.length === 1 && matches[0].email_confirmed_at && !matches[0].deleted_at);
      const runtime = new Client({
        ...database,
        user: 'erp_app_runtime',
        password: runtimePassword,
      });
      await runtime.connect();
      try {
        const setup = passwordTest
          ? require('./password-test.cjs').installPasswordTest
          : postingSetup
            ? require('./posting-setup.cjs').installPosting
            : installAdmin;
        await setup(db, runtime, {
          secondSource,
          tenant,
          company,
          branch,
          uuid,
          subject: matches[0].id,
          basePermissions: staff[0].permissions,
        });
      } finally {
        await runtime.end();
      }
      return;
    }
    assert(users.every(({ email }) => staff.some((entry) => entry.email === email)));
    const setupOnly = process.argv[2] === 'VoucherSetup';
    if (setupOnly) {
      assert(
        staff
          .filter((e) => e.role !== 'bd_voucher_reviewer')
          .every((e) => users.some((u) => u.email === e.email)),
      );
      const result = await db.query(
        "SELECT platform.resolve_user_memberships('supabase',$1) AS auth",
        [users.find((u) => u.email === staff[0].email).id],
      );
      const binding = result.rows[0].auth.roleAssignments.find((a) => a.roleCode === staff[0].role);
      assert(
        binding.companyId === company &&
          binding.tenantId === tenant &&
          binding.roleCode === staff[0].role,
      );
    }
    assert.equal(new Set(staff.map((entry) => entry.password)).size, staff.length);
    const subjects = new Map();
    for (const { email, password: pass } of staff) {
      let user = users.find((entry) => entry.email === email);
      if (!user) {
        const created = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ email, password: pass, email_confirm: true }),
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        });
        assert.equal(created.status, 200);
        user = await created.json();
      }
      assert(user.email === email && user.email_confirmed_at && !user.deleted_at);
      subjects.set(email, user.id);
    }
    await db.query('BEGIN');
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('bd_local_install:'||$1,0))", [
      company,
    ]);
    const active = await db.query(
      "SELECT platform.resolve_user_memberships('supabase',$1) AS auth",
      [subjects.get(staff[0].email)],
    );
    if (setupOnly) assert(active.rows[0].auth);
    if (!active.rows[0].auth)
      await db.query(
        "SELECT platform.bootstrap_upsert_tenant_hierarchy($1,'bd-development','Bangladesh Development','Asia/Dhaka',$2::jsonb)",
        [
          tenant,
          JSON.stringify([
            {
              id: company,
              code: 'BD-DAC',
              legalName: 'Dhaka Travel Desk',
              registrationNumber: 'DEV-BD-4868',
              baseCurrency: 'BDT',
              timezone: 'Asia/Dhaka',
              branches: [{ id: branch, code: 'DAC', name: 'Dhaka HQ' }],
            },
          ]),
        ],
      );
    await db.query("SELECT set_config('app.internal_privileged_tenant_id',$1,true)", [tenant]);
    if (!setupOnly)
      await db.query(
        "INSERT INTO platform.company_editions (id,tenant_id,company_id,edition) VALUES ($1,$2,$3,'BD') ON CONFLICT (tenant_id,company_id) DO NOTHING",
        [uuid(), tenant, company],
      );
    const binding = await db.query(
      'SELECT edition FROM platform.company_editions WHERE tenant_id=$1 AND company_id=$2',
      [tenant, company],
    );
    assert.equal(binding.rows[0]?.edition, 'BD');
    await db.query('COMMIT');
    const runtime = new Client({ ...database, user: 'erp_app_runtime', password: runtimePassword });
    await runtime.connect();
    try {
      // The existing custom-role policies require a tenant-scoped transaction.
      // Publish only this unassigned company role. Resolve exact grants before assignment.
      await runtime.query('BEGIN');
      await configureReviewerRole(runtime);
      await runtime.query('COMMIT');
      await db.query('BEGIN');
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('bd_local_install:'||$1,0))", [
        company,
      ]);
      const actors = new Map();
      for (const entry of staff) {
        if (setupOnly && !entry.permissions) continue;
        actors.set(
          entry.username,
          await provisionStaff(db, subjects.get(entry.email), entry, subjects),
        );
      }
      assert.equal(new Set(actors.values()).size, actors.size);
      await runtime.query('BEGIN');
      if (!setupOnly)
        await configurePayrollTestLedger(runtime, {
          tenant,
          company,
          uuid,
          preparer: actors.get('bd-admin'),
          reviewer: actors.get('bd-payroll-reviewer'),
        });
      await configureVoucherAccounts(runtime, {
        tenant,
        company,
        uuid,
        preparer: actors.get('bd-admin'),
      });
      await runtime.query('COMMIT');
      await db.query('COMMIT');
    } finally {
      await runtime.end();
    }
    process.stdout.write(
      'Local BD voucher maker and two independent company reviewers verified.\n',
    );
  } finally {
    await db.end();
  }
}

async function configureReviewerRole(db) {
  const { role, permissions } = staff.find((e) => e.role === 'bd_voucher_reviewer');
  await db.query(
    "SELECT set_config('app.current_scope_level','tenant',true), set_config('app.current_tenant_id',$1,true)",
    [tenant],
  );
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('bd_local_install:'||$1,0))", [
    company,
  ]);
  const anchor = await db.query(
    "SELECT id FROM platform.companies WHERE tenant_id=$1 AND id=$2 AND registration_number='DEV-BD-4868' AND base_currency='BDT' AND timezone='Asia/Dhaka' AND status='active'",
    [tenant, company],
  );
  assert.equal(anchor.rowCount, 1);
  const existing = await db.query(
    "SELECT id FROM platform.roles WHERE tenant_id=$1 AND code=$2 AND NOT is_system AND scope_level='company' AND status='active'",
    [tenant, role],
  );
  const id = existing.rows[0]?.id ?? uuid();
  if (!existing.rowCount) {
    await db.query(
      "INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,updated_at) VALUES($1,$2,$3,'BD Voucher Reviewer','company',false,now())",
      [id, tenant, role],
    );
    await db.query(
      'INSERT INTO platform.role_permissions(role_id,permission_id) SELECT $1,id FROM platform.permissions WHERE code=ANY($2::text[]) AND is_implemented',
      [id, permissions],
    );
  }
  const grants = await db.query(
    'SELECT p.code FROM platform.role_permissions rp JOIN platform.permissions p ON p.id=rp.permission_id WHERE rp.role_id=$1',
    [id],
  );
  assert.deepEqual(grants.rows.map((g) => g.code).sort(), permissions.slice().sort());
}

async function provisionStaff(
  db,
  subject,
  { email, name, role, permissions, payrollPermission },
  subjects,
) {
  const resolve = async () =>
    (await db.query("SELECT platform.resolve_user_memberships('supabase',$1) AS auth", [subject]))
      .rows[0].auth;
  // Local opt-in only. Never extend the role shared with reviewer 2.
  const baseAssignments = (identity) => {
    assert(!identity.user.isPlatformAdmin);
    const assignments = identity.roleAssignments.filter((assignment) => {
      if (assignment.roleCode !== 'bd_receipt_reviewer') return true;
      assert.equal(email, 'bd-voucher-reviewer-1@bd.serimechan.localhost');
      assert.equal(assignment.tenantId, tenant);
      assert.equal(assignment.companyId, company);
      assert.equal(assignment.scopeLevel, 'company');
      assert.deepEqual([...assignment.permissions].sort(), [
        'travel.ticketing.approve',
        'travel.ticketing.cost',
        'travel.ticketing.read',
      ]);
      return false;
    });
    assert.equal(assignments.length, 1);
    return assignments;
  };
  const existing = await resolve();
  let userId = existing?.user.id;
  let assignment;
  let initial;
  if (existing) {
    if (
      email === staff[0].email &&
      existing.roleAssignments.some((a) => a.roleCode === workspaceRole)
    ) {
      validateAdmin(existing, tenant, company, true);
      return userId;
    }
    [assignment] = baseAssignments(existing);
    assert.equal(assignment.companyId, company);
    assert.equal(assignment.tenantId, tenant);
    assert.equal(assignment.roleCode, role);
    assert.equal(assignment.scopeLevel, 'company');
    if (permissions)
      assert(assignment.permissions.every((permission) => permissions.includes(permission)));
  } else {
    userId = uuid();
    initial = uuid();
    await db.query(
      "SELECT platform.bootstrap_upsert_user_access($1,$2,$3,false,'supabase',$4,$5,$6,null,$7,'company',$8,$9,$10,$11,$12,$13)",
      [
        userId,
        name,
        email,
        subject,
        tenant,
        company,
        permissions ? 'management_viewer' : role,
        uuid(),
        uuid(),
        uuid(),
        uuid(),
        initial,
        uuid(),
      ],
    );
  }
  if (!permissions) {
    const identity = await resolve();
    assert(!identity.user.isPlatformAdmin && identity.roleAssignments.length === 1);
    const linked = identity.roleAssignments[0];
    assert.equal(linked.companyId, company);
    assert.equal(linked.tenantId, tenant);
    assert.equal(linked.roleCode, role);
    assert.equal(linked.scopeLevel, 'company');
    assert(linked.permissions.includes('platform.company.read'));
    assert.deepEqual(
      linked.permissions.filter((code) => code.startsWith('payroll.run.')),
      [payrollPermission],
    );
    return userId;
  }
  await db.query("SELECT set_config('app.internal_privileged_tenant_id',$1,true)", [tenant]);
  let roleId = (
    await db.query(
      "SELECT id FROM platform.roles WHERE tenant_id=$1 AND code=$2 AND NOT is_system AND scope_level='company'",
      [tenant, role],
    )
  ).rows[0]?.id;
  if (!roleId) {
    assert.equal(role, 'subscriber_operations');
    roleId = uuid();
    await db.query(
      "INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,updated_at) VALUES($1,$2,$3,$4,'company',false,now())",
      [roleId, tenant, role, name],
    );
  }
  // Extending a role must never expand access for another user or company.
  const allowed = [];
  for (const member of staff.filter((entry) => entry.role === role)) {
    const identity = (
      await db.query("SELECT platform.resolve_user_memberships('supabase',$1) AS auth", [
        subjects.get(member.email),
      ])
    ).rows[0].auth;
    if (identity) allowed.push(identity.user.id);
  }
  const others = await db.query(
    `SELECT 1 FROM platform.role_assignments a
     WHERE a.role_id=$1 AND a.status='active' AND
       (a.company_id IS DISTINCT FROM $2 OR a.scope_level<>'company'
         OR NOT a.user_id=ANY($3::uuid[])) LIMIT 1`,
    [roleId, company, allowed],
  );
  assert.equal(others.rowCount, 0);
  const added =
    role === 'bd_voucher_reviewer'
      ? { rowCount: 0 }
      : await db.query(
          'INSERT INTO platform.role_permissions(role_id,permission_id) SELECT $1,id FROM platform.permissions WHERE code=ANY($2::text[]) AND is_implemented ON CONFLICT DO NOTHING',
          [roleId, permissions],
        );
  if (initial) {
    const revoked = await db.query(
      "UPDATE platform.role_assignments SET status='revoked',updated_at=now() WHERE tenant_id=$1 AND id=$2 AND user_id=$3 AND company_id=$4",
      [tenant, initial, userId, company],
    );
    assert.equal(revoked.rowCount, 1);
    await db.query(
      "INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,company_id,status,updated_at) VALUES($1,$2,$3,$4,'company',$5,'active',now())",
      [uuid(), tenant, userId, roleId, company],
    );
  }
  if (initial || added.rowCount) {
    await db.query(
      "INSERT INTO audit.security_events(id,tenant_id,company_id,actor_user_id,actor_subject,target_type,target_id,action,outcome,correlation_id,metadata) VALUES($1,$2,$3,$4::uuid,$5,'user_access',$4::uuid::text,'admin.bootstrap.provisioned','success','local-bd-bootstrap',$6::jsonb)",
      [
        uuid(),
        tenant,
        company,
        userId,
        subject,
        JSON.stringify({ roleCode: role, scopeLevel: 'company' }),
      ],
    );
  }
  const identity = await resolve();
  const [primary] = baseAssignments(identity);
  assert.deepEqual([...primary.permissions].sort(), permissions.slice().sort());
  return userId;
}
run().catch((e) => {
  process.stderr.write(
    'BD install stopped: ' +
      [
        e.name,
        e.code,
        e.constraint,
        e.routine,
        e.cause?.code,
        e.stack?.match(/(?:install|administrator|payroll-setup|posting-setup)\.cjs:\d+/)?.[0],
      ]
        .filter(Boolean)
        .join(' ') +
      '\n',
  );
  process.exitCode = 1;
});
