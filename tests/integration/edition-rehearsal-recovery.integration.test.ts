import { createHash, randomUUID as id } from 'node:crypto';
import { editionRehearsalOverviewSchema } from '@erp/contracts';
import { createManagedPgPool, withTenantTransaction } from '@erp/database';
import type { Pool } from 'pg';
import { expect, it } from 'vitest';
import { startEditionRehearsal } from './edition-rehearsal-fixture';

it('restores MY and BD scopes with their grants but leaves disposable operator privileges locked', async () => {
  const fixture = await startEditionRehearsal();
  const { app, operator, operatorSubject, container } = fixture;
  const execute = async (args: string[]) => {
    const outcome = await container.exec(args);
    expect(outcome.exitCode, (args[0] ?? 'Recovery') + ' failed').toBe(0);
    return outcome.output.trim();
  };
  function command(pool: Pool, data: Record<string, unknown>, subject?: string) {
    return withTenantTransaction(pool, operator, async (db) => {
      const result = await db.query<{ result: unknown }>(
        "SELECT platform.subscription_console($1,'aal2',$2,$3,$4,$5) AS result",
        [
          operatorSubject,
          id(),
          createHash('sha256').update(JSON.stringify(data)).digest('hex'),
          data,
          subject ?? null,
        ],
      );
      return result.rows[0]?.result;
    });
  }
  const counts = (database: string) =>
    execute([
      'psql',
      '-XAtq',
      '-U',
      'postgres',
      '-d',
      database,
      '-c',
      'SELECT (SELECT count(*) FROM platform.tenants), (SELECT count(*) FROM platform.companies), (SELECT count(*) FROM platform.company_editions), (SELECT count(*) FROM platform.subscriptions), (SELECT count(*) FROM accounting.journal_entries), (SELECT count(*) FROM travel.ticket_documents)',
    ]);
  let restored: Pool | undefined;
  try {
    const owners = { MY: id(), BD: id() };
    await command(app, {
      action: 'plan',
      name: 'Test',
      version: 0,
      monthly: '10.00',
      yearly: '100.00',
      seats: 3,
      branches: 1,
    });
    for (const edition of ['MY', 'BD'] as const) {
      const code = 'restore-' + edition.toLowerCase();
      const created = await command(app, {
        action: 'create',
        edition,
        code,
        name: 'Synthetic ' + edition,
        owner: 'Synthetic Owner',
        email: code + '@example.invalid',
        registration: '',
        phone: '',
        address: '',
        start: '2000-01-01',
        end: '2099-12-31',
        trial: false,
        plan: 'Test',
        cycle: 'Monthly',
        price: '10.00',
        seats: 3,
        branches: 1,
      });
      expect(created).toMatchObject({ id: expect.any(String) });
      const business = editionRehearsalOverviewSchema
        .parse(await command(app, { action: 'list' }))
        .businesses.find((row) => row.edition === edition);
      if (!business) throw new Error('Missing synthetic company');
      expect(
        await command(
          app,
          { action: 'invite', id: business.id, version: business.version },
          owners[edition],
        ),
      ).toMatchObject({ id: business.id });
    }
    const companies = editionRehearsalOverviewSchema.parse(
      await command(app, { action: 'list' }),
    ).businesses;
    expect(companies).toHaveLength(2);
    const snapshot = async (pool: Pool) => {
      const result = [];
      for (const company of companies) {
        const rows = await pool.query<{
          principal: {
            user: { id: string; isPlatformAdmin: boolean };
            roleAssignments: { permissions: string[] }[];
          };
        }>("SELECT platform.resolve_user_memberships('supabase',$1) AS principal", [
          owners[company.edition],
        ]);
        const principal = rows.rows[0]?.principal;
        if (!principal) throw new Error('Missing subscriber owner');
        expect(principal.user.isPlatformAdmin).toBe(false);
        for (const role of principal.roleAssignments)
          expect(role).toMatchObject({
            tenantId: company.id,
            companyId: company.companyId,
            scopeLevel: 'company',
            status: 'active',
          });
        const permissions = [
          ...new Set(principal.roleAssignments.flatMap((role) => role.permissions)),
        ].sort();
        expect(permissions).toContain('travel.master.manage');
        expect(permissions.includes('travel.ticketing.cost')).toBe(company.edition === 'MY');
        const scope = {
          tenantId: company.id,
          companyId: company.companyId,
          actorId: principal.user.id,
        };
        const locale = await withTenantTransaction(pool, scope, (db) =>
          db.query(
            'SELECT e.tenant_id,e.company_id,e.edition,c.base_currency,c.timezone FROM platform.company_editions e JOIN platform.companies c ON (e.tenant_id,e.company_id)=(c.tenant_id,c.id)',
          ),
        );
        expect(locale.rows).toEqual([
          {
            tenant_id: company.id,
            company_id: company.companyId,
            edition: company.edition,
            base_currency: company.edition === 'BD' ? 'BDT' : 'MYR',
            timezone: company.edition === 'BD' ? 'Asia/Dhaka' : 'Asia/Kuala_Lumpur',
          },
        ]);
        result.push({ scope, permissions, bindings: locale.rows });
      }
      return result;
    };
    const expected = await snapshot(app);
    expect(await counts(fixture.database)).toBe('3|2|2|2|0|0');
    const target = 'seri_recovered';
    // Only the fixture's container-local Unix socket is used. Both commands
    // fail the test independently. No archive, host path or credentials in argv.
    await execute(['createdb', '-U', 'postgres', '-T', 'template0', target]);
    await execute([
      'psql',
      '-XAtq',
      '-U',
      'postgres',
      '-d',
      target,
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      'REVOKE ALL ON DATABASE seri_recovered FROM PUBLIC; GRANT CONNECT, TEMP ON DATABASE seri_recovered TO erp_app_runtime,erp_migrator; GRANT CREATE ON DATABASE seri_recovered TO erp_migrator',
    ]);
    await execute([
      'sh',
      '-ec',
      'set -o pipefail; pg_dump -U postgres -d seri_edition_rehearsal -Fc | pg_restore -U postgres -d seri_recovered --single-transaction --exit-on-error',
    ]);
    expect(await counts(target)).toBe('3|2|2|2|0|0');
    const url = new URL(fixture.runtimeUrl);
    url.pathname = '/' + target;
    restored = createManagedPgPool({
      connectionString: url.href,
      environment: 'test',
      applicationName: 'edition-restore',
      maxConnections: 2,
      connectTimeoutMs: 5000,
    });
    expect(await snapshot(restored)).toEqual(expected);
    expect((await restored.query('SELECT edition FROM platform.company_editions')).rows).toEqual(
      [],
    );
    const marker = (pool: Pool) =>
      withTenantTransaction(pool, operator, (db) =>
        db.query(
          "SELECT platform.edition_rehearsal_enabled($1,'aal2') AS enabled,platform.subscription_access() AS access",
          [operatorSubject],
        ),
      );
    expect((await marker(app)).rows).toEqual([{ enabled: true, access: 'active' }]);
    expect((await marker(restored)).rows).toEqual([{ enabled: false, access: 'blocked' }]);
    await expect(command(restored, { action: 'list' })).rejects.toMatchObject({ code: '42501' });
  } finally {
    try {
      await restored?.end();
    } finally {
      await fixture.close();
    }
  }
}, 180_000);
