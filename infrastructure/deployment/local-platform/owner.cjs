const pg = require('pg');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { HQ_SERVICE_KEY: key, HQ_MIGRATOR: password, HQ_ADMIN_PASSWORD: pass } = process.env;
const hosted = process.argv[2] === 'install-subscribers';
const subscriberRef = 'puwoukgphqxbwalfsseq';
const root = hosted ? 'https://' + subscriberRef + '.supabase.co' : 'https://127.0.0.1:54877';
const test = process.env.PLATFORM_TEST_PROFILE === '1';
const email = test
  ? 'super-admin@test.platform.serimechan.localhost'
  : 'super-admin@platform.serimechan.localhost';
const op = test ? '019b4a00-0faa-7000-8000-000000000067' : '019b4a00-0faa-7000-8000-000000000001';
function uuid() {
  const bytes = crypto.randomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = (bytes[6] & 15) | 112;
  bytes[8] = (bytes[8] & 63) | 128;
  return bytes.toString('hex').replace(/(.{8})(.{4})(.{4})(.{4})(.*)/, '$1-$2-$3-$4-$5');
}
async function run() {
  if (process.argv[2] === 'verify') {
    for (const path of [
      root + '/api/v1/health/ready',
      'https://localhost:54877/sign-in',
      'http://127.0.0.1:4867/',
    ]) {
      const r = await fetch(path, { signal: AbortSignal.timeout(12000) });
      assert.equal(r.status, 200);
      await r.body.cancel();
      process.stdout.write(path + ' ready\n');
    }
    return;
  }
  assert(key && password && pass);
  if (hosted) {
    assert.equal(process.env.SUB_PROJECT_REF, subscriberRef);
    assert(!test && !process.env.PLATFORM_TEST_UNTIL && key.startsWith('sb_secret_'));
  }
  const headers = {
    apikey: key,
    ...(!hosted && { Authorization: 'Bearer ' + key }),
    'Content-Type': 'application/json',
  };
  const db = new pg.Client({
    host: hosted ? 'aws-1-ap-southeast-1.pooler.supabase.com' : '127.0.0.1',
    port: hosted ? 5432 : 54876,
    user: hosted ? 'erp_migrator.' + subscriberRef : 'erp_migrator',
    ssl: hosted && { rejectUnauthorized: true },
    password,
    database: hosted ? 'postgres' : test ? 'seri_subscriptions_test' : 'seri_subscriptions',
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
  });
  await db.connect();
  try {
    const url = root + '/auth/v1/admin/users';
    const auth = await fetch(url + '?page=1&per_page=100', { headers });
    assert.equal(auth.status, 200);
    const users = (await auth.json()).users;
    let owner = users.find((u) => u.email === email);
    if (!owner) {
      assert.equal(users.length, 0, 'Only initialise a fresh installation');
      const created = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ email, password: pass, email_confirm: true }),
      });
      assert.equal(created.status, 200);
      owner = await created.json();
      assert.equal(owner.email, email);
    } else if (hosted) {
      assert(owner.email_confirmed_at && !owner.deleted_at);
      const existing = await db.query(
        "select platform.resolve_user_memberships('supabase',$1) as auth",
        [owner.id],
      );
      assert(existing.rows[0].auth?.user?.isPlatformAdmin, 'Existing login cannot be promoted.');
    }
    await db.query('BEGIN');
    const who = (
      await db.query("select platform.resolve_user_memberships('supabase',$1) as auth", [owner.id])
    ).rows[0].auth;
    if (!who) {
      assert.equal(users.filter((u) => u.email !== email).length, 0);
      await db.query(
        "select platform.bootstrap_upsert_tenant_hierarchy($1,$2,'Seri Mechan Platform','Asia/Kuala_Lumpur','[]'::jsonb)",
        [op, test ? 'platform-test-operator' : 'platform-operator'],
      );
      await db.query(
        "select platform.bootstrap_upsert_user_access($1,'Platform Owner',$2,true,'supabase',$3,$4,null,null,'platform_super_admin','platform',$5,$6,$7,$8,$9,$10)",
        [uuid(), email, owner.id, op, ...Array.from({ length: 6 }, uuid)],
      );
    } else {
      assert.equal(who.user.isPlatformAdmin, true);
      assert.equal(who.tenantMemberships[0].tenantId, op);
    }
    await db.query("select set_config('app.internal_privileged_tenant_id',$1,true)", [op]);
    for (const [name, seats, branches] of [
      ['Starter', 3, 1],
      ['Professional', 10, 3],
      ['Enterprise', 50, 10],
    ]) {
      await db.query(
        'insert into platform.subscription_plans(operator_id,name,terms) values($1,$2,$3) on conflict do nothing',
        [op, name, { name, seats, branches, monthly: '0.00', yearly: '0.00' }],
      );
    }
    await db.query('COMMIT');
    process.stdout.write(
      (hosted ? 'Subscriber' : 'Local') + ' platform owner and plan defaults ready.\n',
    );
  } finally {
    await db.end();
  }
}
run().catch((e) => {
  process.stderr.write(
    'Platform installation stopped: ' +
      (e.code || e.name) +
      ' ' +
      (e.constraint || e.routine || e.cause?.code || e.status || '') +
      '\n',
  );
  process.exitCode = 1;
});
