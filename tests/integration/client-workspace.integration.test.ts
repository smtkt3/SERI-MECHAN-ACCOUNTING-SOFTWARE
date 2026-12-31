import { randomUUID as id } from 'node:crypto';
import { withTenantTransaction } from '@erp/database';
import {
  clientWorkspace,
  defaultClientFeatures,
  type ClientChange,
  subscriptionOverviewSchema,
  subscriptionRequestSchema,
} from '@erp/contracts';
import { expect, it } from 'vitest';
import { startEditionDatabase } from './edition-rehearsal-fixture';

it('publishes reviewed features, isolates businesses and gates temporary support on the subscriber baseline', async () => {
  const fixtureDb = await startEditionDatabase('seri_subscriber_capacity');
  const { app, migrate, close } = fixtureDb;
  try {
    const operator = { tenantId: id(), actorId: id(), scopeLevel: 'tenant' } as const;
    const subject = id(),
      ownerSubject = id(),
      fixture =
        'packages/database/prisma/migrations/20270101010000_client_workspaces/migration.sql';
    await migrate.query((await import('node:fs')).readFileSync(fixture, 'utf8'));
    await migrate.query(
      "SELECT platform.bootstrap_upsert_tenant_hierarchy($1,'test-operator','Test Operator','Asia/Kuala_Lumpur','[]'::jsonb)",
      [operator.tenantId],
    );
    await migrate.query(
      "SELECT platform.bootstrap_upsert_user_access($1,'Test Operator','operator@capacity.example.invalid',true,'supabase',$2,$3,null,null,'platform_super_admin','platform',$4,$5,$6,$7,$8,$9)",
      [operator.actorId, subject, operator.tenantId, ...Array.from({ length: 6 }, () => id())],
    );
    async function run(
      command: Record<string, unknown>,
      key: string = id(),
      link?: string,
      level = 'aal2',
    ) {
      const request = subscriptionRequestSchema.parse({ requestId: key, command });
      return withTenantTransaction(
        app,
        operator,
        async (db) =>
          (
            await db.query<{ result: { id?: string; error?: string; replay?: boolean } }>(
              'SELECT platform.subscription_console($1,$2,$3,$4,$5,$6) AS result',
              [subject, level, key, JSON.stringify(request.command), request.command, link ?? null],
            )
          ).rows[0]?.result,
      );
    }
    const terms = { seats: 3, branches: 2, storageMiB: 3 };
    const billing = {
      plan: 'Agency',
      cycle: 'Monthly',
      price: '149.00',
      trial: false,
      start: '2025-01-01',
      end: '2099-01-01',
    };
    await run({
      action: 'plan',
      name: 'Agency',
      monthly: '149.00',
      yearly: '1490.00',
      version: 0,
      ...terms,
    });
    async function create(code: string) {
      const tenant = (
        await run({
          action: 'create',
          code,
          name: code,
          owner: 'Owner',
          email: code + '@example.invalid',
          phone: '',
          address: '',
          registration: '',
          ...billing,
          ...terms,
        })
      )?.id;
      if (!tenant) throw Error('No agency');
      return tenant;
    }
    const tenantId = await create('test-agency'),
      other = await create('neighbour');
    const browse = async (
      view: string,
      filter = 'All',
      target: string | undefined = tenantId,
      page = 1,
    ) =>
      subscriptionOverviewSchema.parse(
        await run({ action: 'browse', query: { target, view, search: '', filter, page } }),
      );
    await run({ action: 'invite', id: tenantId, version: 1 }, id(), ownerSubject);
    const b = (await browse('usage')).businesses[0];
    if (!b) throw Error('No business');
    const companyId = b.companyId;
    const owner = (
      await app.query<{ actor: string }>(
        "SELECT platform.resolve_user_memberships('supabase',$1)->'user'->>'id' AS actor",
        [ownerSubject],
      )
    ).rows[0]?.actor;
    if (!owner) throw Error('Missing owner');
    const company = { tenantId, companyId, actorId: owner, scopeLevel: 'company' } as const;
    async function exec(
      change: ClientChange,
      version: number,
      client = false,
      target = tenantId,
      level = 'aal2',
      outcome: string | null = null,
    ) {
      return withTenantTransaction(app, client ? company : operator, async (db) => {
        const { rows } = await db.query<{ result: unknown }>(
          'SELECT platform.client_workspace($1,$2,$3,$4) AS result',
          [
            client ? ownerSubject : subject,
            level,
            { id: target, requestId: id(), version, change },
            outcome,
          ],
        );
        const result = rows[0]?.result;
        if (result && typeof result === 'object' && 'error' in result)
          throw Error(String(result.error));
        return clientWorkspace.parse(result);
      });
    }
    const settings = { ...defaultClientFeatures, booking: true, csv: true, summary: true };
    const save = { type: 'save', settings } as const;
    expect((await exec({ type: 'read' }, 0)).live).toEqual(defaultClientFeatures);
    await expect(exec(save, 0, false, tenantId, 'aal1')).rejects.toThrow();
    await expect(exec(save, 0, true)).rejects.toThrow();
    await expect(exec({ type: 'read' }, 0, true, other)).rejects.toThrow();
    const races = await Promise.allSettled([exec(save, 0), exec(save, 0)]);
    expect(races.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await exec({ type: 'read' }, 0, true)).sandbox).toBeNull();
    await expect(exec({ type: 'submit' }, 1)).rejects.toThrow('Run each');
    await exec({ type: 'simulate', kind: 'booking' }, 1);
    const box = (await exec({ type: 'submit' }, 2)).sandbox;
    if (!box) throw Error('Missing sandbox');
    await expect(exec({ type: 'publish' }, 3)).rejects.toThrow('approve');
    const review = { type: 'review', id: box.id, accept: true } as const;
    await expect(exec(review, 3)).rejects.toThrow();
    await exec(review, 3, true);
    expect((await exec({ type: 'publish' }, 4)).live).toEqual(settings);
    expect((await exec({ type: 'read' }, 0, false, other)).version).toBe(0);
    const lookup = { type: 'lookup', kind: 'booking', reference: 'TEST22' } as const;
    expect((await exec(lookup, 5, true, tenantId, 'aal2', 'passed')).connectors[0]?.uses).toBe(1);
    await exec({ type: 'export' }, 6, true);
    await exec({ type: 'suspend', feature: 'booking' }, 7);
    await expect(exec(lookup, 8, true, tenantId, 'aal2', 'passed')).rejects.toThrow();
    const request = {
      type: 'request',
      scope: 'configuration',
      minutes: 15,
      reason: 'Check branch limits',
    } as const;
    const support = (await exec(request, 8)).support;
    if (!support) throw Error('Missing request');
    const inspect = { type: 'inspect', id: support.id } as const;
    const consent = { type: 'consent', id: support.id, accept: true } as const;
    await expect(exec(inspect, 9)).rejects.toThrow();
    await expect(exec(consent, 9)).rejects.toThrow();
    await exec(consent, 9, true);
    const diag = await exec(inspect, 10);
    expect(diag.diagnostics?.items[0]?.value).toBe('1');
    expect(diag.history[0]?.action).toBe('inspect');
    const ended = await exec({ type: 'revoke', id: support.id }, 11, true);
    expect(ended.diagnostics).toBeUndefined();
    await expect(exec(inspect, 12)).rejects.toThrow();
    await expect(app.query('select * from platform.client_workspace_events')).rejects.toThrow();
    const second = await exec({ ...request, scope: 'connections' }, 12);
    if (!second.support) throw Error('Missing second request');
    await exec({ ...consent, id: second.support.id }, 13, true);
    expect(
      (await exec({ ...inspect, id: second.support.id }, 14)).diagnostics?.items[0]?.label,
    ).toBe('BSP evidence files');
    // Simulate yesterday's snapshot on the disposable cluster only. The actual gateway must reject it.
    await withTenantTransaction(migrate, operator, async (db) => {
      await db.query("select set_config('app.internal_privileged_tenant_id',$1,true)", [
        operator.tenantId,
      ]);
      await db.query(
        "insert into platform.client_workspace_events select tenant_id,company_id,operator_id,$1,16,actor_id,now(),side,action,detail,jsonb_set(snapshot,'{support,until}',to_jsonb(now()-interval '1 minute')) from platform.client_workspace_events where tenant_id=$2 and revision=15",
        [id(), tenantId],
      );
    });
    await expect(exec({ ...inspect, id: second.support.id }, 16)).rejects.toThrow();
    expect((await exec({ type: 'read' }, 0, true)).support?.status).toBe('expired');
    // The installed subscriber image targets these 92 baseline migrations. The
    // general accounting development API needs a different set of migrations.
    const image = process.env.ERP_TEST_SUBSCRIBER_IMAGE;
    if (image) {
      if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw Error('Expected immutable local image ID');
      const container = fixtureDb.container.getId();
      if (!/^[a-f0-9]{64}$/.test(container)) throw Error('Invalid test container');
      const { execFileSync } = await import('node:child_process');
      const { readFileSync } = await import('node:fs');
      const output = execFileSync(
        'docker',
        [
          'run',
          '--rm',
          '--pull',
          'never',
          '--network',
          'container:' + container,
          '-i',
          '-e',
          'SERI_WORKSPACE_DISPOSABLE=1',
          '--entrypoint',
          'node',
          image,
          '-',
          subject,
          ownerSubject,
          tenantId,
          companyId,
          other,
        ],
        {
          input: readFileSync('tests/integration/subscriber-workspace-image.cjs'),
          encoding: 'utf8',
          timeout: 60000,
          windowsHide: true,
        },
      );
      expect(output).toContain('Verified pinned subscriber API');
    }
    const books = await withTenantTransaction(
      migrate,
      company,
      async (db) =>
        (
          await db.query<{ journals: string; tickets: string }>(
            'select (select count(*) from accounting.journal_entries) as journals,(select count(*) from travel.ticket_documents) as tickets',
          )
        ).rows,
    );
    expect(books).toEqual([{ journals: '0', tickets: '0' }]);
  } finally {
    await close();
  }
}, 180000);
