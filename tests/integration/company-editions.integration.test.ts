import { randomUUID as id } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createManagedPgPool, withTenantTransaction } from '@erp/database';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDisposablePostgres } from './disposable-postgres';

const migration = '20261215050000_company_editions';
const migrations = resolve(__dirname, '../../packages/database/prisma/migrations');
const operator = { tenantId: id(), actorId: id(), scopeLevel: 'tenant' } as const;
const subject = id();
const local = { tenantId: id(), companyId: id(), actorId: id() };
const branchId = id();
const otherCompany = id();
const read = 'SELECT edition FROM platform.company_editions';
const bind =
  'INSERT INTO platform.company_editions(id,tenant_id,company_id,edition) VALUES($1,$2,$3,$4)';

describe('Company accounting edition database boundary', () => {
  let container: StartedPostgreSqlContainer;
  let migrate: Pool;
  let app: Pool;
  const cleanup: { container?: StartedPostgreSqlContainer; migrate?: Pool; app?: Pool } = {};
  let legacy: { tenantId: string; companyId: string };

  function pool(role?: string, password?: string) {
    const url = new URL(container.getConnectionUri());
    if (role && password) {
      url.username = role;
      url.password = password;
    }
    return createManagedPgPool({
      connectionString: url.href,
      environment: 'test',
      applicationName: 'company-edition-integration',
      maxConnections: 2,
      connectTimeoutMs: 5000,
    });
  }

  const command = (cmd: Record<string, unknown>, key: string = id()) =>
    withTenantTransaction(app, operator, async (db) => {
      const result = await db.query<{ value: { id?: string; error?: string; replay?: boolean } }>(
        "SELECT platform.subscription_console($1,'aal2',$2,$3,$4) AS value",
        [subject, key, JSON.stringify(cmd), cmd],
      );
      return result.rows[0]?.value;
    });

  function business(code: string, edition: string) {
    return {
      action: 'create',
      code,
      edition,
      name: code,
      email: code + '@example.invalid',
      owner: 'Test',
      registration: '',
      phone: '',
      address: '',
      plan: 'Standard',
      cycle: 'Monthly',
      price: '10.00',
      seats: 2,
      branches: 1,
      start: '2026-01-01',
      end: '2026-12-31',
      trial: false,
    };
  }

  async function asOwner<T>(tenant: string, callback: (db: PoolClient) => Promise<T>) {
    return withTenantTransaction(
      migrate,
      { tenantId: tenant, scopeLevel: 'tenant' },
      async (db) => {
        await db.query("SELECT set_config('app.internal_privileged_tenant_id',$1,true)", [tenant]);
        return callback(db);
      },
    );
  }

  async function subscriber(tenant: string) {
    const rows = await asOwner(
      operator.tenantId,
      async (db) =>
        (
          await db.query<{ tenantId: string; companyId: string }>(
            'SELECT tenant_id AS "tenantId", company_id AS "companyId" FROM platform.subscriptions WHERE tenant_id=$1',
            [tenant],
          )
        ).rows,
    );
    const row = rows[0];
    if (!row) throw new Error('Subscriber missing');
    return row;
  }

  beforeAll(async () => {
    container = await startDisposablePostgres('company_editions');
    cleanup.container = container;
    const admin = pool();
    try {
      await admin.query(
        readFileSync(
          resolve(__dirname, '../../infrastructure/docker/postgres/init-roles.sql'),
          'utf8',
        ),
      );
    } finally {
      await admin.end();
    }
    migrate = pool('erp_migrator', 'local_dev_migrator_only');
    cleanup.migrate = migrate;
    app = pool('erp_app_runtime', 'local_dev_runtime_only');
    cleanup.app = app;
    const dirs = readdirSync(migrations, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(dirs).toContain(migration);
    for (const name of dirs) {
      if (name === migration) {
        await migrate.query(
          "SELECT platform.bootstrap_upsert_tenant_hierarchy($1,'edition-operator','Operator','Asia/Kuala_Lumpur','[]'::jsonb)",
          [operator.tenantId],
        );
        await migrate.query(
          "SELECT platform.bootstrap_upsert_user_access($1,'Operator','operator@example.invalid',true,'supabase',$2,$3,null,null,'platform_super_admin','platform',$4,$5,$6,$7,$8,$9)",
          [operator.actorId, subject, operator.tenantId, ...Array.from({ length: 6 }, () => id())],
        );
        await command({
          action: 'plan',
          name: 'Standard',
          monthly: '10.00',
          yearly: '100.00',
          seats: 2,
          branches: 1,
          version: 0,
        });
        const result = await command(business('legacy', 'MY'));
        if (!result?.id) throw new Error('Legacy subscriber setup failed');
        legacy = await subscriber(result.id);
        await asOwner(operator.tenantId, (db) =>
          db.query(
            "UPDATE platform.subscriptions SET profile=profile-'edition' WHERE tenant_id=$1",
            [legacy.tenantId],
          ),
        );
        await migrate.query(
          "SELECT platform.bootstrap_upsert_tenant_hierarchy($1,'local-test','Local','Asia/Dhaka',$2::jsonb)",
          [
            local.tenantId,
            JSON.stringify([
              {
                id: local.companyId,
                code: 'BD',
                legalName: 'Local BD',
                baseCurrency: 'BDT',
                timezone: 'Asia/Dhaka',
                branches: [{ id: branchId, code: 'DAC', name: 'Test' }],
              },
              {
                id: otherCompany,
                code: 'HQ',
                legalName: 'Independent',
                baseCurrency: 'MYR',
                timezone: 'Asia/Kuala_Lumpur',
                branches: [],
              },
            ]),
          ],
        );
      }
      await migrate.query(readFileSync(resolve(migrations, name, 'migration.sql'), 'utf8'));
    }
    await asOwner(local.tenantId, (db) =>
      db.query(bind, [id(), local.tenantId, local.companyId, 'BD']),
    );
  }, 180_000);

  afterAll(async () => {
    try {
      await Promise.all([cleanup.app?.end(), cleanup.migrate?.end()]);
    } finally {
      await cleanup.container?.stop();
    }
  });

  it('binds only legacy MY subscribers, leaves independent companies unbound and removes the temporary policy', async () => {
    expect(
      (await withTenantTransaction(app, { ...legacy, actorId: id() }, (db) => db.query(read))).rows,
    ).toEqual([{ edition: 'MY' }]);
    expect(
      (
        await withTenantTransaction(app, { ...local, companyId: otherCompany }, (db) =>
          db.query(read),
        )
      ).rows,
    ).toEqual([]);
    expect((await migrate.query('SELECT tenant_id FROM platform.subscriptions')).rows).toEqual([]);
    expect(
      (
        await asOwner(operator.tenantId, (db) =>
          db.query(
            "SELECT version, profile ? 'edition' AS changed FROM platform.subscriptions WHERE tenant_id=$1",
            [legacy.tenantId],
          ),
        )
      ).rows,
    ).toEqual([{ version: 1, changed: false }]);
    expect(
      (
        await migrate.query(
          "SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='platform.company_editions'::regclass",
        )
      ).rows,
    ).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
  });

  it('binds the company in the same transaction as the subscription and rejects hosted Bangladesh provisioning', async () => {
    const key = id();
    const params = business('new-company', 'MY');
    const result = await command(params, key);
    if (!result?.id) throw new Error('MY subscriber setup failed');
    expect(await command(params, key)).toMatchObject({ id: result.id, replay: true });
    const created = await subscriber(result.id);
    expect(
      (await withTenantTransaction(app, { ...created, actorId: id() }, (db) => db.query(read)))
        .rows,
    ).toEqual([{ edition: 'MY' }]);
    expect(await command(business('hosted-bd', 'BD'))).toMatchObject({
      error: 'This accounting edition is unavailable.',
    });
    expect(
      (
        await asOwner(operator.tenantId, (db) =>
          db.query('SELECT count(*)::int AS n FROM platform.subscriptions'),
        )
      ).rows,
    ).toEqual([{ n: 2 }]);
    await withTenantTransaction(migrate, { ...created, actorId: id() }, async (db) => {
      expect(
        (
          await db.query(
            `SELECT accounting.journal_company_scope($1,$2) AS scoped,
           (SELECT count(*)::int FROM accounting.journal_entries WHERE tenant_id=$1 AND company_id=$2) AS journals,
           (SELECT count(*)::int FROM travel.ticket_documents WHERE tenant_id=$1 AND company_id=$2) AS tickets`,
            [created.tenantId, created.companyId],
          )
        ).rows,
      ).toEqual([{ scoped: true, journals: 0, tickets: 0 }]);
    });
  });

  it('keeps the MY reminder time in a standalone company alongside a bound Dhaka company', async () => {
    const actorId = id();
    const actorSubject = id();
    await migrate.query(
      "SELECT platform.bootstrap_upsert_user_access($1,'Calendar Test','calendar@example.invalid',false,'supabase',$2,$3,$4,null,'company_admin','company',$5,$6,$7,$8,$9,$10)",
      [actorId, actorSubject, local.tenantId, otherCompany, id(), id(), id(), id(), id(), id()],
    );
    await withTenantTransaction(
      app,
      { tenantId: local.tenantId, companyId: otherCompany, actorId },
      async (db) => {
        const input = {
          operationId: id(),
          kind: 'task',
          title: 'Synthetic reminder',
          notes: '',
          dueDate: '2027-05-10',
          assigneeId: actorId,
          state: 'open',
          remind: true,
          reminderDays: [1],
        };
        await db.query("SELECT business.calendar_access($1,'save',$2)", [actorSubject, input]);
        const row = await db.query<{ scheduled: Date }>(
          `SELECT (business.calendar_access($1, 'list', $2) #>> '{items,0,reminders,0,scheduledAt}')::timestamptz AS scheduled`,
          [actorSubject, { from: '2027-05-01', to: '2027-05-20' }],
        );
        expect(row.rows[0]?.scheduled.toISOString()).toBe('2027-05-09T01:00:00.000Z');
      },
    );
  });

  it('locks the company during binding and rolls back the binding if onboarding fails', async () => {
    await expect(
      asOwner(local.tenantId, async (db) => {
        await db.query(bind, [id(), local.tenantId, otherCompany, 'MY']);
        await expect(
          asOwner(local.tenantId, async (editor) => {
            await editor.query("SET LOCAL lock_timeout = '300ms'");
            await editor.query("UPDATE platform.companies SET timezone='Asia/Dhaka' WHERE id=$1", [
              otherCompany,
            ]);
          }),
        ).rejects.toMatchObject({ code: '55P03' });
        throw new Error('Abort synthetic onboarding');
      }),
    ).rejects.toThrow('Abort synthetic onboarding');
    expect(
      (
        await withTenantTransaction(app, { ...local, companyId: otherCompany }, (db) =>
          db.query(read),
        )
      ).rows,
    ).toEqual([]);
  });

  it('exposes only a matching company or active branch and fails closed for missing, stale and mixed scopes', async () => {
    for (const scope of [local, { ...local, branchId }]) {
      expect((await withTenantTransaction(app, scope, (db) => db.query(read))).rows).toEqual([
        { edition: 'BD' },
      ]);
      // Exercise both RLS policies used by the API's workspace lookup.
      const profile = await withTenantTransaction(app, scope, (db) =>
        db.query(
          `SELECT e.edition, c.base_currency, c.timezone
             FROM platform.company_editions e JOIN platform.companies c
               ON c.tenant_id=e.tenant_id AND c.id=e.company_id AND c.status='active'
            WHERE e.tenant_id=$1 AND e.company_id=$2`,
          [scope.tenantId, scope.companyId],
        ),
      );
      expect(profile.rows).toEqual([
        { edition: 'BD', base_currency: 'BDT', timezone: 'Asia/Dhaka' },
      ]);
    }
    for (const scope of [
      operator,
      { ...local, tenantId: legacy.tenantId },
      { ...local, branchId: id() },
      { tenantId: local.tenantId, companyId: local.companyId },
    ]) {
      expect((await withTenantTransaction(app, scope, (db) => db.query(read))).rows).toEqual([]);
    }
    expect((await app.query(read)).rows).toEqual([]);
    await withTenantTransaction(app, local, async (db) => {
      await db.query(
        "SELECT set_config('app.current_scope_level','branch',true),set_config('app.current_branch_id','invalid',true)",
      );
      expect((await db.query(read)).rows).toEqual([]);
    });
  });

  it('prevents runtime grants or profile drift and requires consistent, scoped migrator bindings', async () => {
    for (const sql of [
      "UPDATE platform.company_editions SET edition='MY'",
      'DELETE FROM platform.company_editions',
      'INSERT INTO platform.company_editions DEFAULT VALUES',
    ]) {
      await expect(withTenantTransaction(app, local, (db) => db.query(sql))).rejects.toMatchObject({
        code: '42501',
      });
    }
    await expect(
      asOwner(local.tenantId, (db) => db.query(bind, [id(), local.tenantId, otherCompany, 'BD'])),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      asOwner(local.tenantId, (db) => db.query(bind, [id(), local.tenantId, otherCompany, 'XX'])),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      asOwner(local.tenantId, (db) =>
        db.query(bind, [id(), local.tenantId, legacy.companyId, 'MY']),
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      asOwner(local.tenantId, (db) =>
        db.query("UPDATE platform.companies SET timezone='Asia/Kuala_Lumpur' WHERE id=$1", [
          local.companyId,
        ]),
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      asOwner(operator.tenantId, (db) =>
        db.query('UPDATE platform.subscriptions SET profile=$1 WHERE tenant_id=$2', [
          { edition: 'BD' },
          legacy.tenantId,
        ]),
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
