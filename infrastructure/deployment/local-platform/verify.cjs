// Roll back every record. The operator and subscriber exist for this transaction only.
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { randomUUID: id } = require('node:crypto');
async function verify() {
  const db = new Client({
    host: '127.0.0.1',
    port: 54876,
    database:
      process.env.PLATFORM_TEST_PROFILE === '1' ? 'seri_subscriptions_test' : 'seri_subscriptions',
    user: 'erp_migrator',
    password: process.env.HQ_MIGRATOR,
    statement_timeout: 12000,
    connectionTimeoutMillis: 4000,
  });
  await db.connect();
  const query = (sql, args) => db.query(sql, args).then((r) => r.rows[0]);
  const op = id(),
    actor = id(),
    subject = id(),
    code = 'test-' + id().slice(0, 7);
  try {
    await query('BEGIN');
    await query(
      "select platform.bootstrap_upsert_tenant_hierarchy($1,$2,'Testing','Asia/Kuala_Lumpur','[]'::jsonb)",
      [op, code + '-op'],
    );
    await query(
      "select platform.bootstrap_upsert_user_access($1,'Test Owner',$2,true,'supabase',$3,$4,null,null,'platform_super_admin','platform',$5,$6,$7,$8,$9,$10)",
      [actor, code + '@example.invalid', subject, op, ...Array.from({ length: 6 }, id)],
    );
    const scope = async (t) =>
      query(
        "select set_config('app.current_tenant_id',$1,true),set_config('app.current_actor_id',$2,true),set_config('app.current_scope_level','tenant',true)",
        [t, actor],
      );
    await scope(op);
    async function call(cmd = { action: 'list' }, auth = null, key = id()) {
      const result = (
        await query("select platform.subscription_console($1,'aal2',$2,$3,$4,$5) as value", [
          subject,
          key,
          JSON.stringify(cmd),
          cmd,
          auth,
        ])
      ).value;
      return result;
    }
    const base = {
      action: 'plan',
      name: 'Premium',
      monthly: '95.50',
      yearly: '950',
      seats: 3,
      branches: 1,
      version: 0,
    };
    await call(base);
    const today = (await call()).today;
    const info = {
      name: 'Test business',
      registration: '',
      owner: 'Test',
      email: 'test@example.invalid',
      phone: '',
      address: '',
    };
    const terms = {
      cycle: 'Monthly',
      plan: 'Premium',
      price: '95.50',
      seats: 3,
      branches: 1,
      start: today,
      end: today,
      trial: false,
    };
    const created = await call({ action: 'create', code, ...info, ...terms });
    assert.ok(created.id);
    const business = async () => {
      const all = (await call()).businesses;
      assert.equal(all.length, 1);
      return all[0];
    };
    const target = async () => ({ id: created.id, version: (await business()).version });
    assert.equal((await business()).status, 'Active');
    const admin = id();
    await call({ action: 'invite', ...(await target()) }, admin);
    const member = (
      await query("select platform.resolve_user_memberships('supabase',$1) as result", [admin])
    ).result;
    assert.equal(member.companyMemberships.length, 1);
    assert.equal(member.user.isPlatformAdmin, false);
    assert.equal(member.tenantMemberships.length, 1);
    assert.equal(member.companyMemberships[0].companyId, (await business()).companyId);
    const assigned = member.roleAssignments;
    assert.equal(assigned.length, 2);
    assert.ok(
      assigned.every(
        (r) =>
          r.tenantId === created.id &&
          r.companyId === member.companyMemberships[0].companyId &&
          r.scopeLevel === 'company' &&
          r.status === 'active',
      ),
    );
    const expected = (
      await query(
        "SELECT array_agg(code::text ORDER BY code) AS codes FROM platform.permissions WHERE is_implemented AND scope_level IN ('company','branch')",
      )
    ).codes;
    const effective = [...new Set(assigned.flatMap((r) => r.permissions))].sort();
    assert.deepEqual(effective, [...expected, 'platform.tenant.read'].sort());
    process.stdout.write(
      'Verified all ' +
        expected.length +
        ' company and branch permissions. No platform or tenant management.\n',
    );
    await call({ action: 'invite', ...(await target()) }, admin);
    assert.deepEqual(
      (
        await query("select platform.resolve_user_memberships('supabase',$1) as result", [admin])
      ).result.roleAssignments
        .map((r) => r.assignmentId)
        .sort(),
      assigned.map((r) => r.assignmentId).sort(),
    );
    await call({ action: 'profile', ...(await target()), ...info, name: 'Changed' });
    assert.equal((await business()).name, 'Changed');
    await call({ action: 'terms', ...(await target()), ...terms, seats: 8 });
    assert.equal((await business()).seats, 8);
    const key = id(),
      cmd = { action: 'payment', ...(await target()), reference: code, amount: '35.03' };
    await call(cmd, null, key);
    assert.ok((await call(cmd, null, key)).replay);
    assert.equal((await business()).due, '60.47');
    assert.ok((await call(cmd)).error);
    assert.ok((await call({ ...cmd, ...(await target()), amount: '61.00' })).error);
    await call({ ...cmd, ...(await target()), reference: code + 'b', amount: '60.47' });
    await call({ action: 'renew', ...(await target()), end: '2099-01-01' });
    assert.equal((await business()).end, '2099-01-01');
    await call({ action: 'suspend', ...(await target()), reason: 'Test' });
    async function access(expected) {
      await scope(created.id);
      assert.equal(
        (await query('select platform.subscription_access() as result')).result,
        expected,
      );
      await scope(op);
    }
    await access('blocked');
    await call({ action: 'resume', ...(await target()) });
    await access('active');
    await call({
      action: 'terms',
      ...(await target()),
      ...terms,
      start: '2020-01-01',
      end: '2020-02-01',
    });
    await access('read');
    assert.equal((await call()).collected, '95.50');
    async function denied(sql, args, expected) {
      await query('SAVEPOINT restricted');
      await assert.rejects(query(sql, args), expected);
      await query('ROLLBACK TO SAVEPOINT restricted');
    }
    await denied(
      'SELECT platform.subscription_console($1,\'aal1\',NULL,NULL,\'{"action":"list"}\',NULL)',
      [subject],
      { code: '42501' },
    );
    await query("select set_config('app.internal_privileged_tenant_id',$1,true)", [created.id]);
    await denied(
      "INSERT INTO platform.branches(id,tenant_id,company_id,code,name,updated_at) VALUES ($1,$2,$3,'SECOND','Second',now())",
      [id(), created.id, member.companyMemberships[0].companyId],
      /SUBSCRIPTION_BRANCH_LIMIT/,
    );
    await call({ action: 'terms', ...(await target()), ...terms, seats: 1 });
    await query("select set_config('app.internal_privileged_tenant_id',$1,true)", [created.id]);
    await denied(
      "INSERT INTO platform.tenant_memberships(id,tenant_id,user_id,status,updated_at) VALUES ($1,$2,$3,'active',now())",
      [id(), created.id, actor],
      /SUBSCRIPTION_STAFF_LIMIT/,
    );
    await scope(created.id);
    await query("select set_config('app.current_actor_id',$1,true)", [member.user.id]);
    await denied(
      'SELECT platform.subscription_console($1,\'aal2\',NULL,NULL,\'{"action":"list"}\',NULL)',
      [admin],
      { code: '42501' },
    );
    if (process.env.PLATFORM_TEST_PROFILE === '1') {
      const testOperator = '019b4a00-0faa-7000-8000-000000000067';
      const users = await fetch('https://127.0.0.1:54877/auth/v1/admin/users', {
        headers: {
          apikey: process.env.HQ_SERVICE_KEY,
          Authorization: 'Bearer ' + process.env.HQ_SERVICE_KEY,
        },
      });
      assert.equal(users.status, 200);
      const tester = (await users.json()).users.find(
        (u) => u.email === 'super-admin@test.platform.serimechan.localhost',
      );
      assert.ok(tester);
      const identity = (
        await query("select platform.resolve_user_memberships('supabase',$1) as result", [
          tester.id,
        ])
      ).result;
      await scope(testOperator);
      await query("select set_config('app.current_actor_id',$1,true)", [identity.user.id]);
      const read =
        'SELECT platform.subscription_console($1,\'aal1\',NULL,NULL,\'{"action":"list"}\',NULL) as result';
      assert.ok((await query(read, [tester.id])).result.plans.length > 0);
      const expired = await query(
        "update platform.tenants set created_at=clock_timestamp()-interval '169 hours' where id=$1 returning id",
        [testOperator],
      );
      assert.equal(expired.id, testOperator);
      await denied(read, [tester.id], { code: '42501' });
      process.stdout.write('Expired password test access rejected.\n');
    }
    process.stdout.write('PostgreSQL subscription checks passed. Rolling back.\n');
  } catch (e) {
    process.stderr.write(
      [e.code, e.message, e.where, e.constraint, e.stack?.split('\n')[1]].join(' ') + '\n',
    );
    process.exitCode = 1;
  } finally {
    await query('ROLLBACK');
    await db.end();
  }
}
void verify();
