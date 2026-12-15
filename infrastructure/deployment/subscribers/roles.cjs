// Run once for the separate, empty subscriber project. No hosted HQ credentials.
const { Client } = require('pg');
const assert = require('node:assert/strict');
const ref = 'puwoukgphqxbwalfsseq';
const env = process.env;
const connect = async (role, password) => {
  assert.match(password, /^[A-F0-9]{64}gZ8$/);
  assert.equal(env.PGHOST, 'aws-1-ap-southeast-1.pooler.supabase.com');
  const db = new Client({
    host: env.PGHOST,
    port: 5432,
    database: 'postgres',
    user: role + '.' + ref,
    password,
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 12000,
    statement_timeout: 15000,
    query_timeout: 20000,
  });
  await db.connect();
  const {
    rows: [info],
  } = await db.query('select current_user, current_database() as db');
  assert.equal(info.current_user, role);
  assert.equal(info.db, 'postgres');
  return db;
};
async function setup() {
  const roles = [
    ['erp_migrator', env.SUB_MIGRATOR],
    ['erp_app_runtime', env.SUB_RUNTIME],
  ];
  const owner = await connect('postgres', env.PGPASSWORD);
  try {
    await owner.query('BEGIN');
    const check = await owner.query(
      "select to_regnamespace('platform') as platform, to_regnamespace('accounting') as accounting, to_regclass('public._prisma_migrations') as migrations",
    );
    assert.ok(Object.values(check.rows[0]).every((v) => v === null));
    for (const [name, secret] of roles) {
      assert.match(secret, /^[A-F0-9]{64}gZ8$/);
      const existing = await owner.query('select 1 from pg_roles where rolname=$1', [name]);
      if (!existing.rowCount)
        await owner.query(
          `CREATE ROLE ${name} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD '${secret}'`,
        );
    }
    await owner.query(
      'GRANT CONNECT, CREATE, TEMP ON DATABASE postgres TO erp_migrator; GRANT USAGE, CREATE ON SCHEMA public TO erp_migrator; GRANT CONNECT, TEMP ON DATABASE postgres TO erp_app_runtime',
    );
    await owner.query('COMMIT');
  } finally {
    await owner.end();
  }
  for (const [name, secret] of roles) {
    const db = await connect(name, secret);
    try {
      const {
        rows: [r],
      } = await db.query(
        "select rolsuper or rolcreatedb or rolcreaterole or rolinherit or rolbypassrls as elevated, has_database_privilege(current_user,'postgres','CREATE') or has_schema_privilege(current_user,'public','CREATE') as ddl from pg_roles where rolname=current_user",
      );
      assert.equal(r.elevated, false);
      assert.equal(r.ddl, name === 'erp_migrator');
      if (name === 'erp_migrator') {
        await db.query('BEGIN');
        for (const type of ['TABLES', 'SEQUENCES', 'FUNCTIONS'])
          await db.query(
            `ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator REVOKE ALL ON ${type} FROM PUBLIC,anon,authenticated`,
          );
        await db.query('COMMIT');
      }
      process.stdout.write(name + ' verified\n');
    } finally {
      await db.end();
    }
  }
}
setup().catch((e) => {
  process.stderr.write('Subscriber bootstrap stopped ' + (e.code || e.name) + '\n');
  process.exitCode = 1;
});
