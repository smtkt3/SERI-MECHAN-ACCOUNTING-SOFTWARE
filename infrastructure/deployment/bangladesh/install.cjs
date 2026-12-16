// Deliberately limited to the local BD development cluster. No hosted mode.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { Client } = require('pg');
const tenant = '019b4a00-0faa-7000-8000-000000004868';
const company = '019b4a00-0faa-7000-8001-000000004868';
const branch = '019b4a00-0faa-7000-8002-000000004868';
const email = 'bd-admin@bd.serimechan.localhost';
const role = 'subscriber_operations';
const permissions = [
  'platform.company.read',
  'platform.branch.read',
  'travel.master.read',
  'travel.master.manage',
  'travel.reporting.read',
  'travel.ticketing.read',
];
function uuid() {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = (bytes[6] & 15) | 112;
  bytes[8] = (bytes[8] & 63) | 128;
  return bytes.toString('hex').replace(/(.{8})(.{4})(.{4})(.{4})(.*)/, '$1-$2-$3-$4-$5');
}
async function run() {
  const { HQ_SERVICE_KEY: key, HQ_ADMIN_PASSWORD: pass, HQ_MIGRATOR: password } = process.env;
  assert(
    key &&
      pass &&
      password &&
      process.env.NODE_ENV !== 'production' &&
      process.env.NODE_ENV !== 'staging',
  );
  const db = new Client({
    host: '127.0.0.1',
    port: 54886,
    database: 'seri_bd_development',
    user: 'erp_migrator',
    password,
    connectionTimeoutMillis: 5000,
    statement_timeout: 12000,
    query_timeout: 15000,
  });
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
    const users = (await auth.json()).users;
    assert(users.length === 0 || (users.length === 1 && users[0].email === email));
    let user = users[0];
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
    await db.query('BEGIN');
    const membership = async () =>
      (await db.query("select platform.resolve_user_memberships('supabase',$1) AS auth", [user.id]))
        .rows[0].auth;
    if (!(await membership())) {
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
      // The synthetic bootstrap accepts system templates only. Replace the temporary
      // read role inside this same transaction, before any membership becomes visible.
      const userId = uuid(),
        initial = uuid(),
        roleId = uuid(),
        assignment = uuid();
      await db.query(
        "SELECT platform.bootstrap_upsert_user_access($1,'Bangladesh Administrator',$2,false,'supabase',$3,$4,$5,null,'management_viewer','company',$6,$7,$8,$9,$10,$11)",
        [userId, email, user.id, tenant, company, uuid(), uuid(), uuid(), uuid(), initial, uuid()],
      );
      await db.query("SELECT set_config('app.internal_privileged_tenant_id',$1,true)", [tenant]);
      const revoked = await db.query(
        "UPDATE platform.role_assignments SET status='revoked',updated_at=now() WHERE tenant_id=$1 AND id=$2 AND user_id=$3 AND company_id=$4",
        [tenant, initial, userId, company],
      );
      assert.equal(revoked.rowCount, 1);
      await db.query(
        "INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,updated_at) VALUES($1,$2,$3,'BD local directory and reports','company',false,now())",
        [roleId, tenant, role],
      );
      const grants = await db.query(
        'INSERT INTO platform.role_permissions(role_id,permission_id) SELECT $1,id FROM platform.permissions WHERE code=ANY($2::text[]) AND is_implemented',
        [roleId, permissions],
      );
      assert.equal(grants.rowCount, permissions.length);
      await db.query(
        "INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,company_id,status,updated_at) VALUES($1,$2,$3,$4,'company',$5,'active',now())",
        [assignment, tenant, userId, roleId, company],
      );
      await db.query(
        "INSERT INTO audit.security_events(id,tenant_id,company_id,actor_user_id,actor_subject,target_type,target_id,action,outcome,correlation_id,metadata) VALUES($1,$2,$3,$4,$5,'user_access',$6,'admin.bootstrap.provisioned','success','local-bd-bootstrap',$7::jsonb)",
        [
          uuid(),
          tenant,
          company,
          userId,
          user.id,
          userId,
          JSON.stringify({
            roleCode: role,
            scopeLevel: 'company',
            revokedAssignment: initial,
            assignment,
          }),
        ],
      );
    }
    const identity = await membership();
    assert(!identity.user.isPlatformAdmin && identity.roleAssignments.length === 1);
    const assignment = identity.roleAssignments[0];
    assert(
      assignment.companyId === company &&
        assignment.tenantId === tenant &&
        assignment.roleCode === role &&
        assignment.scopeLevel === 'company',
    );
    assert.deepEqual([...assignment.permissions].sort(), permissions.slice().sort());
    await db.query("SELECT set_config('app.internal_privileged_tenant_id',$1,true)", [tenant]);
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
    process.stdout.write('BD local company, Dhaka branch and non-posting user verified.\n');
  } finally {
    await db.end();
  }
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
        e.stack?.match(/install\.cjs:\d+/)?.[0],
      ]
        .filter(Boolean)
        .join(' ') +
      '\n',
  );
  process.exitCode = 1;
});
