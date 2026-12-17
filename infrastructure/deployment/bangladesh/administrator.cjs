const assert = require('node:assert/strict');

// Frozen list from the local Malaysian administrator. New permissions require review.
// Payroll preparation is already granted by subscriber_operations on the company.
const role = 'bd_workspace_administrator';
const matchingPermissions = [
  'accounting.account.create',
  'accounting.account.deactivate',
  'accounting.account.export',
  'accounting.account.import',
  'accounting.account.read',
  'accounting.account.update',
  'accounting.coa.manage',
  'accounting.configuration.approve',
  'accounting.configuration.manage',
  'accounting.configuration.read',
  'accounting.control_account.manage',
  'accounting.currency.manage',
  'accounting.currency.read',
  'accounting.dimension.manage',
  'accounting.document_numbering.manage',
  'accounting.exchange_rate.approve',
  'accounting.exchange_rate.manage',
  'accounting.financial_year.manage',
  'accounting.financial_year.read',
  'accounting.journal.approve',
  'accounting.journal.backdate',
  'accounting.journal.create',
  'accounting.journal.post',
  'accounting.journal.reverse',
  'accounting.ledger.read',
  'accounting.period.lock',
  'accounting.period.manage',
  'accounting.period.read',
  'accounting.period.reopen',
  'accounting.posting_config.manage',
  'accounting.refund_policy.approve',
  'finance.cheque.deposit_company',
  'identity.invitation.cancel',
  'identity.invitation.read',
  'identity.membership.manage',
  'identity.membership.read',
  'identity.permission.read',
  'identity.role.assign',
  'identity.role.create',
  'identity.role.read',
  'identity.role.update',
  'identity.user.invite',
  'identity.user.read',
  'identity.user.suspend',
  'operations.exceptions.assign',
  'operations.exceptions.configure',
  'operations.exceptions.export',
  'operations.exceptions.read',
  'operations.exceptions.scan',
  'operations.exceptions.verify',
  'operations.exceptions.work',
  'platform.branch.create',
  'platform.branch.deactivate',
  'platform.branch.read',
  'platform.branch.update',
  'platform.company.create',
  'platform.company.deactivate',
  'platform.company.read',
  'platform.company.update',
  'platform.department.manage',
  'platform.department.read',
  'platform.tenant.read',
  'security.audit.read',
  'travel.master.manage',
  'travel.master.read',
  'travel.reporting.read',
  'travel.ticketing.approve',
  'travel.ticketing.collect',
  'travel.ticketing.collect_company_items',
  'travel.ticketing.correct',
  'travel.ticketing.cost',
  'travel.ticketing.draft',
  'travel.ticketing.link_company_sales',
  'travel.ticketing.pay',
  'travel.ticketing.pay_company_items',
  'travel.ticketing.post',
  'travel.ticketing.read',
  'travel.ticketing.refund_company_sources',
  'travel.ticketing.supervise_sales',
].sort();
const effective = [...matchingPermissions, 'payroll.run.prepare'].sort();
const email = 'bd-admin@bd.serimechan.localhost';

function validateAdmin(identity, tenant, company, expanded) {
  const { user, roleAssignments: assignments, tenantMemberships, companyMemberships } = identity;
  assert(user.status === 'active' && !user.isPlatformAdmin && user.primaryEmail === email);
  assert(tenantMemberships.length === 1 && tenantMemberships[0].tenantId === tenant);
  assert(companyMemberships.length === 1 && companyMemberships[0].companyId === company);
  assert(assignments.every((a) => a.tenantId === tenant && !a.branchId));
  const codes = expanded
    ? ['subscriber_operations', 'company_admin', role]
    : ['subscriber_operations'];
  assert.deepEqual(assignments.map((a) => a.roleCode).sort(), codes.sort());
  for (const a of assignments) {
    const tenantScoped = a.roleCode === role;
    assert.equal(a.scopeLevel, tenantScoped ? 'tenant' : 'company');
    assert.equal(a.companyId, tenantScoped ? null : company);
    assert.equal(a.isSystemRole, a.roleCode === 'company_admin');
    if (tenantScoped) assert.deepEqual([...a.permissions].sort(), matchingPermissions);
  }
  if (expanded)
    assert.deepEqual([...new Set(assignments.flatMap((a) => a.permissions))].sort(), effective);
}

// This operation is separate from ledger provisioning and never creates an identity.
async function installAdmin(
  db,
  runtime,
  { tenant, company, branch, subject, uuid, basePermissions },
) {
  const resolve = async () =>
    (await db.query("SELECT platform.resolve_user_memberships('supabase',$1) AS auth", [subject]))
      .rows[0].auth;
  await db.query('BEGIN');
  try {
    await db.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('bd_local_install:'||$1,0)),set_config('app.internal_privileged_tenant_id',$2,true)",
      [company, tenant],
    );
    const identity = await resolve();
    const expanded = identity?.roleAssignments.some((a) => a.roleCode === role);
    validateAdmin(identity, tenant, company, expanded);
    assert.deepEqual(
      identity.roleAssignments
        .find((a) => a.roleCode === 'subscriber_operations')
        .permissions.slice()
        .sort(),
      basePermissions.slice().sort(),
    );
    const userId = identity.user.id;
    const anchor = await db.query(
      `SELECT 1 FROM platform.tenants t JOIN platform.companies c ON t.id=c.tenant_id
       JOIN platform.branches b ON b.tenant_id=t.id AND b.company_id=c.id
       JOIN platform.company_editions e ON e.tenant_id=t.id AND e.company_id=c.id
       JOIN platform.company_memberships m ON m.tenant_id=t.id AND m.company_id=c.id
       WHERE t.id=$1 AND t.code='bd-development' AND c.id=$2 AND b.id=$3 AND m.user_id=$4
       AND t.status='active' AND c.status='active' AND b.status='active' AND m.status='active'
       AND c.registration_number='DEV-BD-4868' AND c.base_currency='BDT'
       AND c.timezone='Asia/Dhaka' AND e.edition='BD'
       AND NOT EXISTS (SELECT 1 FROM platform.companies WHERE tenant_id=t.id AND id<>c.id)
       FOR UPDATE OF m`,
      [tenant, company, branch, userId],
    );
    assert.equal(anchor.rowCount, 1);
    // Use the standard isolated custom-role policy. The new role is inert until both
    // assignments and the security event commit in the installer's transaction.
    await runtime.query('BEGIN');
    await runtime.query(
      "SELECT set_config('app.current_scope_level','tenant',true),set_config('app.current_tenant_id',$1,true)",
      [tenant],
    );
    const current = await runtime.query(
      "SELECT id FROM platform.roles WHERE tenant_id=$1 AND code=$2 AND NOT is_system AND status='active' AND scope_level='tenant' FOR UPDATE",
      [tenant, role],
    );
    const roleId = current.rows[0]?.id ?? uuid();
    if (!current.rowCount) {
      assert(!expanded);
      await runtime.query(
        "INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,updated_at) VALUES($1,$2,$3,'Local Bangladesh workspace administrator','tenant',false,now())",
        [roleId, tenant, role],
      );
      const inserted = await runtime.query(
        "INSERT INTO platform.role_permissions(role_id,permission_id) SELECT $1,id FROM platform.permissions WHERE code=ANY($2::text[]) AND is_implemented AND scope_level<>'platform'",
        [roleId, matchingPermissions],
      );
      assert.equal(inserted.rowCount, matchingPermissions.length);
    }
    const actual = await runtime.query(
      "SELECT p.code FROM platform.role_permissions rp JOIN platform.permissions p ON p.id=rp.permission_id WHERE rp.role_id=$1 AND p.is_implemented AND p.scope_level<>'platform' ORDER BY p.code",
      [roleId],
    );
    assert.deepEqual(actual.rows.map((r) => r.code).sort(), matchingPermissions);
    await runtime.query('COMMIT');
    const template = await db.query(
      "SELECT id FROM platform.roles WHERE code='company_admin' AND is_system AND scope_level='company' AND status='active'",
    );
    assert.equal(template.rowCount, 1);
    const templateId = template.rows[0].id;
    const previous = await db.query(
      `SELECT user_id,status FROM platform.role_assignments
       WHERE tenant_id=$1 AND (role_id=$2 OR (user_id=$3 AND role_id=$4)) FOR UPDATE`,
      [tenant, roleId, userId, templateId],
    );
    // A revoked assignment or an unrelated holder must never be silently restored or edited.
    assert.equal(previous.rowCount, expanded ? 2 : 0);
    assert(previous.rows.every((r) => r.user_id === userId && r.status === 'active'));
    if (!expanded) {
      const assignmentIds = [uuid(), uuid()];
      await db.query(
        `INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,company_id,status,updated_at)
         VALUES ($1,$3,$4,$5,'company',$6,'active',now()),($2,$3,$4,$7,'tenant',null,'active',now())`,
        [...assignmentIds, tenant, userId, templateId, company, roleId],
      );
      await db.query(
        `INSERT INTO audit.security_events(id,tenant_id,company_id,actor_subject,target_type,target_id,action,outcome,correlation_id,metadata)
         VALUES ($1,$2,$3,'database:'||session_user,'user_access',$4,'demo.workspace_access.granted','success',$5,$6::jsonb)`,
        [
          uuid(),
          tenant,
          company,
          userId,
          uuid(),
          JSON.stringify({
            roles: ['company_admin', role],
            assignmentIds,
            permissions: matchingPermissions,
            reason: 'Local MY and BD administrator parity',
          }),
        ],
      );
    }
    await db.query("SELECT set_config('app.internal_privileged_tenant_id','',true)");
    validateAdmin(await resolve(), tenant, company, true);
    await db.query('COMMIT');
    process.stdout.write(
      'Verified bd-admin with ' +
        effective.length +
        ' effective permissions. ' +
        (expanded ? 'Assignments unchanged.' : 'Two local assignments recorded.') +
        '\n',
    );
  } catch (error) {
    await runtime.query('ROLLBACK');
    await db.query('ROLLBACK');
    throw error;
  }
}
module.exports = { installAdmin, validateAdmin, role, effective };
