// ADR-073. Run manually once, outside the images, on a fresh private project.
// There is no resume, seed, password reset, invitation or automatic MFA path.
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { rootCertificates } from 'node:tls';
import { stagingProject } from '../profile.mjs';

const tenant = '019b4a00-0faa-7000-8000-000000000073';
const alias = 'super-admin@platform.serimechan.localhost';
const database = new URL('../../../../packages/database/', import.meta.url);
const history = new URL('prisma/migrations/', database);
const tables = [
  'platform.tenants',
  'platform.companies',
  'platform.branches',
  'platform.users',
  'platform.external_identities',
  'platform.tenant_memberships',
  'platform.company_memberships',
  'platform.branch_memberships',
  'platform.role_assignments',
  'platform.subscriptions',
  'platform.subscription_plans',
  'platform.subscription_events',
  'accounting.journal_entries',
  'accounting.journal_lines',
];
function check(condition) {
  if (!condition) throw Error('Private operator bootstrap refused.');
}

export function configuration(env) {
  const ref = env.STAGING_PROJECT;
  const db = URL.parse(env.DIRECT_DATABASE_URL ?? '');
  const pooled =
    db &&
    /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(db.hostname) &&
    db.username === 'erp_migrator.' + ref;
  check(
    stagingProject(ref) &&
      ref === env.EXPECTED_STAGING_PROJECT &&
      env.NODE_ENV !== 'production' &&
      env.NODE_TLS_REJECT_UNAUTHORIZED !== '0' &&
      /^sb_secret_[A-Za-z0-9_-]{20,}$/.test(env.STAGING_ADMIN_KEY) &&
      typeof env.STAGING_OPERATOR_PASSWORD === 'string' &&
      env.STAGING_OPERATOR_PASSWORD.trim().length >= 16 &&
      env.STAGING_OPERATOR_PASSWORD.length <= 128 &&
      env.DATABASE_SSL_ROOT_CERT_PATH &&
      db &&
      /^postgres(ql)?:$/.test(db.protocol) &&
      (pooled ||
        (db.hostname === 'db.' + ref + '.supabase.co' && db.username === 'erp_migrator')) &&
      db.password &&
      db.port === '5432' &&
      db.pathname === '/postgres' &&
      !db.search &&
      !db.hash,
  );
  return { db, pooled, ref };
}

function uuid7() {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = (bytes[6] & 15) | 112;
  bytes[8] = (bytes[8] & 63) | 128;
  return bytes.toString('hex').replace(/(.{8})(.{4})(.{4})(.{4})(.*)/, '$1-$2-$3-$4-$5');
}

export function migrationManifest() {
  const names = readdirSync(history, { withFileTypes: true })
    .filter((item) => item.isDirectory())
    .map((item) => item.name)
    .sort();
  check(names.length === 193 && names.at(-1) === '20270101201000_voucher_posting_plans');
  return new Map(
    names.map((name) => {
      const raw = readFileSync(new URL(name + '/migration.sql', history), 'utf8');
      // Prisma stores the byte digest of the submitted SQL, including mixed Windows
      // checkout line endings. Preserve both fully-normalized checkout variants.
      const sql = raw.replaceAll('\r\n', '\n');
      const digest = (value) => createHash('sha256').update(value).digest('hex');
      return [name, [digest(raw), digest(sql), digest(sql.replaceAll('\n', '\r\n'))]];
    }),
  );
}

async function verifyInstallation(client, manifest) {
  const role = await client.query(`SELECT session_user='erp_migrator' AND current_user=session_user
    AND current_database()='postgres' AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit)
    AS ok FROM pg_catalog.pg_roles WHERE rolname=current_user`);
  check(role.rows[0]?.ok === true);
  await client.query('LOCK TABLE public._prisma_migrations IN SHARE MODE NOWAIT');
  const applied =
    await client.query(`SELECT migration_name, checksum, finished_at IS NOT NULL AS complete
    FROM public._prisma_migrations WHERE rolled_back_at IS NULL`);
  check(
    manifest.size === 193 &&
      applied.rows.length === 193 &&
      new Set(applied.rows.map((row) => row.migration_name)).size === 193 &&
      applied.rows.every(
        (row) => row.complete && manifest.get(row.migration_name)?.includes(row.checksum),
      ),
  );
  // A COUNT(*) may return zero because of FORCE RLS. Only untouched, locked
  // heaps qualify, even a previously populated and emptied table fails closed.
  await client.query('LOCK TABLE ' + tables.join(', ') + ' IN SHARE ROW EXCLUSIVE MODE NOWAIT');
  const empty = await client.query(
    `SELECT count(*)=cardinality($1::regclass[]) AND
      bool_and(relkind='r' AND pg_catalog.pg_relation_size(oid) = 0) AS ok
    FROM pg_catalog.pg_class WHERE oid = ANY($1::regclass[])`,
    [tables],
  );
  check(empty.rows[0]?.ok === true);
}

function ownerIsValid(user) {
  return (
    user?.email === alias &&
    !!user.email_confirmed_at &&
    !user.deleted_at &&
    !user.is_anonymous &&
    /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(user.id)
  );
}

async function install(client, subject) {
  const membership = async () =>
    (
      await client.query("SELECT platform.resolve_user_memberships('supabase',$1) AS principal", [
        subject,
      ])
    ).rows[0]?.principal;
  check((await membership()) === null);
  const user = uuid7();
  await client.query(
    "SELECT platform.bootstrap_upsert_tenant_hierarchy($1,'private-staging-operator','Private staging operator','Asia/Kuala_Lumpur','[]'::jsonb)",
    [tenant],
  );
  await client.query(
    "SELECT platform.bootstrap_upsert_user_access($1,'Staging operator',$2,true,'supabase',$3,$4,null,null,'platform_super_admin','platform',$5,$6,$7,$8,$9,$10)",
    [user, alias, subject, tenant, ...Array.from({ length: 6 }, uuid7)],
  );
  const principal = await membership();
  const role = principal?.roleAssignments?.[0];
  const member = principal?.tenantMemberships?.[0];
  check(
    principal?.user?.id === user &&
      principal.user.primaryEmail === alias &&
      principal.user.isPlatformAdmin === true &&
      principal.user.status === 'active' &&
      principal.user.identityStatus === 'active' &&
      principal.tenantMemberships.length === 1 &&
      member.tenantId === tenant &&
      member.membershipStatus === 'active' &&
      member.tenantStatus === 'active' &&
      principal.companyMemberships.length === 0 &&
      principal.branchMemberships.length === 0 &&
      principal.roleAssignments.length === 1 &&
      role.roleCode === 'platform_super_admin' &&
      role.tenantId === tenant &&
      role.scopeLevel === 'platform' &&
      role.status === 'active' &&
      role.permissions.includes('platform.tenant.manage'),
  );
}

export async function bootstrap(env, client, send, manifest = migrationManifest()) {
  const { ref } = configuration(env);
  const users = async (create = false) => {
    const target = 'https://' + ref + '.supabase.co/auth/v1/admin/users';
    const response = await send(target + (create ? '' : '?page=1&per_page=2'), {
      method: create ? 'POST' : 'GET',
      headers: { apikey: env.STAGING_ADMIN_KEY, 'Content-Type': 'application/json' },
      ...(create && {
        body: JSON.stringify({
          email: alias,
          password: env.STAGING_OPERATOR_PASSWORD,
          email_confirm: true,
        }),
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    const identity = response.headers.get('sb-project-ref');
    check(response.ok && (!identity || identity === ref));
    return response.json();
  };
  let stage = 'database preflight';
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL idle_in_transaction_session_timeout = '40s'");
    await verifyInstallation(client, manifest);
    stage = 'auth preflight';
    const existing = await users();
    check(Array.isArray(existing.users) && existing.users.length === 0);
    stage = 'auth create - reconcile before any retry';
    const created = await users(true);
    check(ownerIsValid(created));
    const verified = await users();
    check(
      verified.users?.length === 1 &&
        ownerIsValid(verified.users[0]) &&
        verified.users[0].id === created.id,
    );
    stage = 'operator binding - reconcile existing auth identity';
    await install(client, created.id);
    stage = 'commit uncertain - reconcile before any retry';
    await client.query('COMMIT');
    return { migrations: 193, operator: 'provisioned', mfa: 'enrolment required', companies: 0 };
  } catch {
    await client.query('ROLLBACK').catch(() => undefined);
    throw Error(stage);
  }
}

async function run() {
  const env = process.env;
  const { db, pooled } = configuration(env);
  const certificate = new X509Certificate(readFileSync(env.DATABASE_SSL_ROOT_CERT_PATH));
  check(
    certificate.ca &&
      certificate.validFromDate <= new Date() &&
      certificate.validToDate > new Date(),
  );
  const { Client } = createRequire(new URL('package.json', database))('pg');
  const client = new Client({
    host: db.hostname,
    port: 5432,
    user: db.username,
    password: decodeURIComponent(db.password),
    database: 'postgres',
    ssl: {
      rejectUnauthorized: true,
      servername: db.hostname,
      ca: pooled ? [certificate.toString(), ...rootCertificates] : certificate.toString(),
    },
    connectionTimeoutMillis: 10000,
    statement_timeout: 12000,
    query_timeout: 15000,
  });
  client.on('error', () => {
    process.exitCode = 1;
  });
  try {
    await client.connect();
    const manifest = migrationManifest();
    const report = await bootstrap(env, client, fetch, manifest).catch((error) => {
      process.stderr.write('Private operator stopped at ' + error.message + '.\n');
      process.exitCode = 1;
    });
    if (report) process.stdout.write(JSON.stringify(report) + '\n');
  } finally {
    await client.end();
  }
}
if (import.meta.main)
  run().catch(() => {
    process.stderr.write('Private operator configuration or connection refused.\n');
    process.exitCode = 1;
  });
