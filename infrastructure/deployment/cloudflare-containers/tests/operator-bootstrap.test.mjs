import { describe, expect, it, vi } from 'vitest';
import { bootstrap, configuration, migrationManifest } from '../operator/bootstrap.mjs';

const project = 'abcdefghijklmnopqrst';
const env = {
  STAGING_PROJECT: project,
  EXPECTED_STAGING_PROJECT: project,
  STAGING_ADMIN_KEY: 'sb_secret_' + 'a'.repeat(30),
  STAGING_OPERATOR_PASSWORD: 'synthetic offline fixture',
  DATABASE_SSL_ROOT_CERT_PATH: 'not-used-in-unit-tests.crt',
  DIRECT_DATABASE_URL:
    'postgres://erp_migrator:fixture@db.' + project + '.supabase.co:5432/postgres',
};
const user = {
  id: '109b4a00-0faa-7000-8000-000000000073',
  email: 'super-admin@platform.serimechan.localhost',
  email_confirmed_at: '2026-12-31T00:00:00Z',
};
const manifest = migrationManifest();
function rehearsal(options = {}) {
  let principal = null;
  const query = vi.fn(async (sql, values) => {
    if (sql.includes('FROM pg_catalog.pg_roles')) return { rows: [{ ok: !options.wrongRole }] };
    if (sql.includes('SELECT migration_name')) {
      const rows = Array.from(manifest, ([migration_name, [checksum]]) => ({
        migration_name,
        checksum,
        complete: true,
      }));
      if (options.missing) rows.pop();
      if (options.drift) rows[0].checksum = '0'.repeat(64);
      if (options.incomplete) rows[0].complete = false;
      return { rows };
    }
    if (sql.includes('pg_catalog.pg_relation_size')) return { rows: [{ ok: !options.used }] };
    if (sql.includes('platform.resolve_user_memberships')) return { rows: [{ principal }] };
    if (sql.includes('bootstrap_upsert_user_access')) {
      const [id, primaryEmail, subject, tenantId] = values;
      expect(subject).toBe(user.id);
      expect(tenantId).toBe('019b4a00-0faa-7000-8000-000000000073');
      principal = {
        user: {
          id,
          primaryEmail,
          isPlatformAdmin: true,
          status: 'active',
          identityStatus: 'active',
        },
        tenantMemberships: [{ tenantId, membershipStatus: 'active', tenantStatus: 'active' }],
        branchMemberships: [],
        companyMemberships: [],
        roleAssignments: [
          {
            roleCode: 'platform_super_admin',
            tenantId,
            scopeLevel: 'platform',
            status: 'active',
            permissions: options.incompleteRole ? [] : ['platform.tenant.manage'],
          },
        ],
      };
    }
    if (sql === 'COMMIT' && options.uncertain) throw Error(env.STAGING_ADMIN_KEY);
    return { rows: [] };
  });
  let created = false;
  const send = vi.fn(async (url, init) => {
    const target = 'https://' + project + '.supabase.co/auth/v1/admin/users';
    expect(init.redirect).toBe('error');
    if (init.method === 'GET') {
      expect(url).toBe(target + '?page=1&per_page=2');
      return Response.json({ users: created || options.existing ? [user] : [] });
    }
    expect(url).toBe(target);
    expect(JSON.parse(init.body)).toEqual({
      email: user.email,
      password: env.STAGING_OPERATOR_PASSWORD,
      email_confirm: true,
    });
    created = true;
    if (options.timeout) throw Error(env.STAGING_OPERATOR_PASSWORD);
    return Response.json(options.unconfirmed ? { ...user, email_confirmed_at: null } : user);
  });
  return { query, send, run: () => bootstrap(env, { query }, send, manifest) };
}

describe('offline private operator installation', () => {
  it('accepts verified staging-only direct and session pooler targets', () => {
    expect(configuration(env).pooled).toBe(false);
    const pooled =
      'postgresql://erp_migrator.' +
      project +
      ':fixture@aws-1-test.pooler.supabase.com:5432/postgres';
    expect(configuration({ ...env, DIRECT_DATABASE_URL: pooled }).pooled).toBe(true);
    for (const invalid of [
      { EXPECTED_STAGING_PROJECT: 'other' },
      { NODE_ENV: 'production' },
      { STAGING_ADMIN_KEY: 'anon' },
      { STAGING_OPERATOR_PASSWORD: 'short' },
      { DATABASE_SSL_ROOT_CERT_PATH: '' },
      { DIRECT_DATABASE_URL: pooled.replace(project, 'b'.repeat(20)) },
      { DIRECT_DATABASE_URL: pooled.replace('5432', '6543') },
      { DIRECT_DATABASE_URL: pooled.replace('erp_migrator', 'postgres') },
      { DIRECT_DATABASE_URL: pooled + '?sslmode=disable' },
      { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    ])
      expect(() => configuration({ ...env, ...invalid })).toThrow('refused');
    for (const ref of ['pnipvspmywinnbnwzhkf', 'pkfvrkrfwrmtxeeaxzsg', 'puwoukgphqxbwalfsseq']) {
      expect(() =>
        configuration({
          ...env,
          STAGING_PROJECT: ref,
          EXPECTED_STAGING_PROJECT: ref,
          DIRECT_DATABASE_URL: pooled.replace(project, ref),
        }),
      ).toThrow('refused');
    }
  });
  it.each(['used', 'wrongRole', 'missing', 'drift', 'incomplete'])(
    'blocks %s before reaching Auth',
    async (key) => {
      const { run, send, query } = rehearsal({ [key]: true });
      await expect(run()).rejects.toThrow('database preflight');
      expect(send).not.toHaveBeenCalled();
      expect(query).toHaveBeenLastCalledWith('ROLLBACK');
    },
  );
  it('never adopts an existing Auth identity', async () => {
    const { run, send, query } = rehearsal({ existing: true });
    await expect(run()).rejects.toThrow('auth preflight');
    expect(send).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenLastCalledWith('ROLLBACK');
  });
  it.each(['timeout', 'unconfirmed', 'incompleteRole', 'uncertain'])(
    'does not retry %s or leak provider errors',
    async (key) => {
      const { run, send, query } = rehearsal({ [key]: true });
      await expect(run()).rejects.toThrow('reconcile');
      expect(send.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
      expect(query).toHaveBeenLastCalledWith('ROLLBACK');
    },
  );
  it('binds the verified subject exactly once with no plan, company, mail or MFA writes', async () => {
    const { run, send, query } = rehearsal();
    await expect(run()).resolves.toEqual({
      migrations: 193,
      operator: 'provisioned',
      mfa: 'enrolment required',
      companies: 0,
    });
    expect(send.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'POST', 'GET']);
    expect(query).toHaveBeenLastCalledWith('COMMIT');
    expect(
      query.mock.calls.filter(([sql]) => sql.includes('bootstrap_upsert_user_access')),
    ).toHaveLength(1);
    expect(
      query.mock.calls.some(([sql]) =>
        /\b(?:INSERT|DELETE|UPDATE|ALTER|DROP|TRUNCATE)\b/.test(sql),
      ),
    ).toBe(false);
  });
});
