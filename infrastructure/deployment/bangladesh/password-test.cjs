const assert = require('node:assert/strict');
const { validateAdmin } = require('./administrator.cjs');

// ADR-052. Only the local installer can initialise a missing test binding.
// A repeat can neither replace an administrator nor override their later choice.
async function installPasswordTest(db, _runtime, { tenant, company, branch, subject, uuid }) {
  assert.equal(tenant, '019b4a00-0faa-7000-8000-000000004868');
  assert.equal(company, '019b4a00-0faa-7000-8001-000000004868');
  await db.query('BEGIN');
  try {
    await db.query("SET LOCAL lock_timeout='5s'");
    await db.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('bd_local_install:'||$1,0)),set_config('app.internal_privileged_tenant_id',$2,true)",
      [company, tenant],
    );
    const identity = (
      await db.query("SELECT platform.resolve_user_memberships('supabase',$1) AS auth", [subject])
    ).rows[0].auth;
    validateAdmin(identity, tenant, company, true);
    const actor = identity.user.id;
    const anchor = await db.query(
      `SELECT 1 FROM platform.tenants t JOIN platform.companies c ON t.id=c.tenant_id
       JOIN platform.branches b ON (b.tenant_id,b.company_id)=(t.id,c.id)
       JOIN platform.company_editions e ON (e.tenant_id,e.company_id)=(t.id,c.id)
       JOIN platform.company_memberships m ON (m.tenant_id,m.company_id)=(t.id,c.id)
       WHERE current_database()='seri_bd_development' AND session_user='erp_migrator'
       AND t.id=$1 AND t.code='bd-development' AND c.id=$2 AND b.id=$3 AND m.user_id=$4
       AND t.status='active' AND c.status='active' AND b.status='active' AND m.status='active'
       AND c.registration_number='DEV-BD-4868' AND c.code='BD-DAC' AND c.base_currency='BDT'
       AND c.timezone='Asia/Dhaka' AND e.edition='BD'
       AND NOT EXISTS (SELECT FROM platform.companies WHERE tenant_id=t.id AND id<>c.id)
       FOR UPDATE OF m`,
      [tenant, company, branch, actor],
    );
    assert.equal(anchor.rowCount, 1);
    await db.query(
      "SELECT set_config('app.current_scope_level','company',true),set_config('app.current_tenant_id',$1,true),set_config('app.current_company_id',$2,true),set_config('app.current_actor_id',$3,true)",
      [tenant, company, actor],
    );
    const existing = await db.query(
      'SELECT administrator_id,mode FROM config.workspace_authenticator_settings WHERE tenant_id=$1 FOR UPDATE',
      [tenant],
    );
    if (existing.rowCount) {
      assert.equal(existing.rows[0].administrator_id, actor);
      assert.equal(
        existing.rows[0].mode,
        'off',
        'Change the existing policy only through Settings.',
      );
    } else {
      assert.equal(
        (
          await db.query(
            'SELECT NOT EXISTS (SELECT FROM accounting.journal_entries) AND NOT EXISTS (SELECT FROM travel.ticket_documents) AS empty',
          )
        ).rows[0].empty,
        true,
      );
      await db.query(
        "INSERT INTO config.workspace_authenticator_settings(tenant_id,administrator_id,mode,verify_draft_periods) VALUES($1,$2,'off',false)",
        [tenant, actor],
      );
      await db.query(
        `INSERT INTO audit.security_events(id,tenant_id,company_id,actor_subject,target_type,target_id,action,outcome,correlation_id,metadata)
         VALUES ($1,$2,$3,'database:'||session_user,'workspace_authenticator_policy',$2::uuid::text,
         'identity.authenticator_policy.changed','success',$4,$5)`,
        [
          uuid(),
          tenant,
          company,
          uuid(),
          {
            administrator: actor,
            previous: null,
            current: { mode: 'off', verifyDraftPeriods: false, version: 1 },
            reason: 'ADR-052 local password-only testing on 4868',
          },
        ],
      );
    }
    assert.equal(
      (
        await db.query(
          "SELECT platform.local_transaction_assured('aal1') AND NOT platform.local_transaction_assured('unknown') AS allowed",
        )
      ).rows[0].allowed,
      true,
    );
    await db.query('COMMIT');
    process.stdout.write('Local Dhaka password-only test policy verified. No documents posted.\n');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

module.exports = { installPasswordTest };
