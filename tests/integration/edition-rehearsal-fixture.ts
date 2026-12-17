import { randomBytes, randomUUID as id } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { createApiApplication as apiFactory } from '@erp/api';
import { createManagedPgPool } from '@erp/database';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { Pool } from 'pg';
import { expect, vi } from 'vitest';
import { startDisposablePostgres } from './disposable-postgres';

const root = resolve(__dirname, '../..');
const sql = (name: string) => readFileSync(resolve(root, name), 'utf8');
const installer = sql('infrastructure/deployment/edition-rehearsal/install.sql');

// The December 16 subscriber release has 89 base migrations plus capacity and settings.
// Rehearse ADR-044 on that release, without later accounting or edition dependencies.
function subscriberBaseline(migrations: string[]) {
  const base = migrations.slice(
    0,
    migrations.indexOf('20261215040000_subscription_operations') + 1,
  );
  expect(base).toHaveLength(89);
  return [
    ...base,
    '20261216010000_subscriber_capacity_controls',
    '20261216020000_subscriber_settings',
    '20261216030000_subscriber_operator_controls',
  ];
}

// One isolated cluster per caller. Supplier APIs, mail and installed workspaces
// cannot be selected here. The synthetic operator has no company assignments.
type EditionDatabase =
  'seri_edition_rehearsal' | 'seri_bd_development' | 'seri_subscriber_capacity';
export async function startEditionDatabase(database: EditionDatabase) {
  const db = await startDisposablePostgres(database);
  const resources: { app?: Pool; migrate?: Pool } = {};
  const close = async () => {
    try {
      await Promise.all([resources.app?.end(), resources.migrate?.end()]);
    } finally {
      await db.stop();
    }
  };
  try {
    function urlFor(role: string, password: string) {
      const url = new URL(db.getConnectionUri());
      url.username = role;
      url.password = password;
      return url.href;
    }
    function connect(connectionString: string) {
      return createManagedPgPool({
        connectionString,
        environment: 'test',
        applicationName: 'edition-rehearsal-integration',
        maxConnections: 2,
        connectTimeoutMs: 5000,
      });
    }
    const admin = connect(db.getConnectionUri());
    try {
      await admin.query(sql('infrastructure/docker/postgres/init-roles.sql'));
    } finally {
      await admin.end();
    }
    const migrate = connect(urlFor('erp_migrator', 'local_dev_migrator_only'));
    resources.migrate = migrate;
    const runtimeUrl = urlFor('erp_app_runtime', 'local_dev_runtime_only');
    const app = connect(runtimeUrl);
    resources.app = app;
    const dir = 'packages/database/prisma/migrations';
    const client = await migrate.connect();
    try {
      const migrations = readdirSync(resolve(root, dir), { withFileTypes: true })
        .filter((row) => row.isDirectory())
        .map((row) => row.name)
        .sort();
      const selected =
        database === 'seri_subscriber_capacity' ? subscriberBaseline(migrations) : migrations;
      for (const name of selected) {
        await client.query(sql(dir + '/' + name + '/migration.sql'));
      }
    } finally {
      client.release();
    }
    return { app, migrate, runtimeUrl, close, database, container: db };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function startEditionRehearsal() {
  const operator = {
    tenantId: '019b4a00-0faa-7000-8000-000000000068',
    actorId: id(),
    scopeLevel: 'tenant',
  } as const;
  const operatorSubject = id();
  const fixture = await startEditionDatabase('seri_edition_rehearsal');
  try {
    const client = await fixture.migrate.connect();
    try {
      await expect(client.query(installer)).rejects.toMatchObject({ code: '42501' });
      await client.query('ROLLBACK');
      await client.query("SET app.install_edition_rehearsal='disposable'");
      await client.query(installer);
      await client.query('RESET app.install_edition_rehearsal');
      await client.query(
        "SELECT platform.bootstrap_upsert_tenant_hierarchy($1,'edition-test-operator','Test Operator','Asia/Kuala_Lumpur','[]'::jsonb)",
        [operator.tenantId],
      );
      await client.query(
        "SELECT platform.bootstrap_upsert_user_access($1,'Test Operator','operator@edition.example.invalid',true,'supabase',$2,$3,null,null,'platform_super_admin','platform',$4,$5,$6,$7,$8,$9)",
        [
          operator.actorId,
          operatorSubject,
          operator.tenantId,
          ...Array.from({ length: 6 }, () => id()),
        ],
      );
    } finally {
      client.release();
    }

    return { ...fixture, operator, operatorSubject };
  } catch (error) {
    await fixture.close();
    throw error;
  }
}

// The installation selector uses module-level environment checks. Nest's
// database connection always targets the newly created Testcontainers relay.
export async function startEditionApi(
  fixture: Awaited<ReturnType<typeof startEditionDatabase>>,
  invite?: (payload: unknown) => Response,
): Promise<{
  api: Awaited<ReturnType<typeof apiFactory>>;
  token: (subject: string, aal: 'aal1' | 'aal2') => Promise<string>;
}> {
  const operator = fixture.database === 'seri_edition_rehearsal';
  const origin = operator ? 'https://127.0.0.1:54897' : 'https://127.0.0.1:54887';
  const issuer = origin + '/auth/v1';
  const jwks = issuer + '/.well-known/jwks.json';
  const moduleProfile = {
    ...(operator
      ? { ERP_EDITION_REHEARSAL: '1', ERP_SUBSCRIPTIONS_LOCAL: '1' }
      : { ERP_COMPANY_EDITION: 'BD', ERP_BD_RECORDS: '1' }),
    NODE_ENV: 'development',
    HOST: '127.0.0.1',
    DATABASE_URL: 'postgresql://erp_app_runtime@127.0.0.1:5432/' + fixture.database,
    SUPABASE_URL: origin,
    SUPABASE_AUTH_ISSUER: issuer,
    SUPABASE_AUTH_JWKS_URL: jwks,
    MFA_ENFORCEMENT_MODE: 'enforced',
  };
  for (const [k, v] of Object.entries(moduleProfile)) vi.stubEnv(k, v);
  const key = await generateKeyPair('ES256');
  const publicKey = {
    ...(await exportJWK(key.publicKey)),
    kid: 'only-ephemeral',
    alg: 'ES256',
    use: 'sig',
  };
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const address = input instanceof Request ? input.url : input.toString();
    if (address === jwks) return Response.json({ keys: [publicKey] });
    if (
      operator &&
      invite &&
      address === issuer + '/admin/generate_link' &&
      init?.method === 'POST'
    ) {
      if (typeof init.body !== 'string') throw new Error('Expected an invitation JSON payload');
      return invite(JSON.parse(init.body));
    }
    throw new Error('Unexpected outbound request in the rehearsal');
  });
  const { createApiApplication } = await import('@erp/api');
  const api = await createApiApplication({
    envOverrides: {
      ...moduleProfile,
      DATABASE_URL: fixture.runtimeUrl,
      SUPABASE_SERVICE_ROLE_KEY: id(),
      MASTER_ENTRY_PROFILE_KEY: randomBytes(32).toString('hex'),
      LOG_LEVEL: 'silent',
      LOG_PRETTY: 'false',
      SWAGGER_ENABLED: 'false',
      INVITATION_DELIVERY_MODE: 'local_capture',
    },
  });
  const token = async (subject: string, aal: 'aal1' | 'aal2') =>
    new SignJWT({ aal, session_id: id() })
      .setProtectedHeader({ alg: 'ES256', kid: 'only-ephemeral', typ: 'JWT' })
      .setIssuer(issuer)
      .setAudience('authenticated')
      .setSubject(subject)
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(key.privateKey);
  try {
    await api.init();
    await api.getHttpAdapter().getInstance().ready();
    return { api, token };
  } catch (error) {
    await api.close();
    throw error;
  }
}
