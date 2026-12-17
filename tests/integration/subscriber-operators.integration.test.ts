import { randomUUID as id } from 'node:crypto';
import { withTenantTransaction } from '@erp/database';
import {
  operatorPanelSchema,
  subscriptionRequestSchema,
  platformDefaults,
  operatorDefaults,
} from '@erp/contracts';
import { expect, it } from 'vitest';
import { startEditionDatabase } from './edition-rehearsal-fixture';

it('isolates console roles, evidence and domain plans on the subscriber baseline', async () => {
  const { app, migrate, close } = await startEditionDatabase('seri_subscriber_capacity');
  try {
    const tenantId = id(),
      owner = id(),
      operator = id(),
      staff = id();
    await migrate.query(
      "SELECT platform.bootstrap_upsert_tenant_hierarchy($1,'test-operator','Test Operator','Asia/Kuala_Lumpur','[]'::jsonb)",
      [tenantId],
    );
    await migrate.query(
      "SELECT platform.bootstrap_upsert_user_access($1,'Test Operator','owner@example.invalid',true,'supabase',$2,$3,null,null,'platform_super_admin','platform',$4,$5,$6,$7,$8,$9)",
      [owner, operator, tenantId, ...Array.from({ length: 6 }, () => id())],
    );
    let member = '';
    async function run(
      cmd: Record<string, unknown>,
      delegate = false,
      link?: string,
      key: string = id(),
      level = 'aal2',
    ) {
      const { command } = subscriptionRequestSchema.parse({ requestId: key, command: cmd });
      return withTenantTransaction(
        app,
        { tenantId, actorId: delegate ? member : owner, scopeLevel: 'tenant' },
        async (db) =>
          (
            await db.query<{
              result: { id?: string; error?: string; email?: string; replay?: boolean };
            }>('SELECT platform.subscription_console($1,$2,$3,$4,$5,$6) AS result', [
              delegate ? staff : operator,
              level,
              key,
              JSON.stringify(command),
              command,
              link ?? null,
            ])
          ).rows[0]?.result,
      );
    }
    const panel = { action: 'operatorPanel', page: 1, search: '' };
    const view = async (delegate = false) => operatorPanelSchema.parse(await run(panel, delegate));
    expect((await view()).role).toBe('Owner');
    await expect(run(panel, false, undefined, id(), 'aal1')).rejects.toThrow();
    expect(
      await run({
        action: 'settings',
        version: 0,
        preferences: { ...platformDefaults, ...operatorDefaults, security: { idleMinutes: 12 } },
        reason: 'Review controls',
      }),
    ).not.toHaveProperty('error');
    expect((await view()).idleMinutes).toBe(12);
    const invite = {
      action: 'teamInvite',
      name: 'Limited',
      role: 'Auditor',
      email: 'audit@example.invalid',
    };
    const key = id();
    expect(await run(invite, false, undefined, key)).toEqual({ email: invite.email });
    expect(await run(invite, false, staff, key)).toEqual({ id: key });
    expect(await run(invite, false, staff, key)).toMatchObject({ replay: true });
    expect(await run(invite)).toHaveProperty('error');
    member = (await view()).team[0]?.userId ?? '';
    expect(member).toBeTruthy();
    const permissions = (
      await app.query<{
        auth: {
          user: { isPlatformAdmin: boolean };
          companyMemberships: unknown[];
          roleAssignments: { permissions: string[] }[];
        };
      }>("SELECT platform.resolve_user_memberships('supabase',$1) AS auth", [staff])
    ).rows[0]?.auth;
    expect(permissions?.user.isPlatformAdmin).toBe(false);
    expect(permissions?.companyMemberships).toEqual([]);
    expect(permissions?.roleAssignments.map((r) => r.permissions)).toEqual([
      ['platform.tenant.read'],
    ]);
    expect(await view(true)).toMatchObject({ role: 'Auditor', team: [] });
    expect(
      await run(
        { action: 'browse', query: { view: 'directory', filter: 'All', search: '', page: 1 } },
        true,
      ),
    ).toHaveProperty('error');
    expect(await run(invite, true)).toHaveProperty('error');
    const evidence = {
      action: 'backupEvidence',
      kind: 'Database',
      outcome: 'Succeeded',
      completed: '2025-10-03T12:00:00.000Z',
      retainedUntil: '2025-10-19',
      reference: 'DB-321',
    };
    expect(await run(evidence, true)).toHaveProperty('error');
    const role = (role: string, version: number, paused = false) =>
      run({ action: 'teamChange', userId: member, version, role, paused, reason: 'Change scope' });
    expect(await role('Technical administrator', 1)).toHaveProperty('id');
    expect(await role('Administrator', 1)).toHaveProperty('error');
    expect(await run(evidence, true)).toHaveProperty('id');
    expect(await run(evidence, true)).toHaveProperty('error');
    expect(
      await run(
        { ...evidence, completed: '2099-01-01T12:00:00.000Z', retainedUntil: '2099-04-19' },
        true,
      ),
    ).toHaveProperty('error');
    expect((await view()).records[0]?.reference).toBe('DB-321');
    expect(await role('Administrator', 2, true)).toHaveProperty('id');
    await expect(view(true)).rejects.toThrow();
    expect(await role('Administrator', 3)).toHaveProperty('id');
    const terms = { seats: 3, branches: 2, storageMiB: 5 };
    await run({
      action: 'plan',
      name: 'Agency',
      monthly: '149.00',
      yearly: '1490.00',
      version: 0,
      ...terms,
    });
    const create = {
      action: 'create',
      name: 'Test Agency',
      owner: 'Test Contact',
      email: invite.email,
      phone: '',
      address: '',
      registration: '',
      code: 'test-agency',
      plan: 'Agency',
      cycle: 'Monthly',
      price: '149.00',
      trial: false,
      start: '2025-01-01',
      end: '2099-01-01',
      ...terms,
    };
    expect(await run(create)).toHaveProperty('error');
    const target = (await run({ ...create, email: 'agency@example.invalid' }))?.id;
    expect(target).toBeTruthy();
    const client = (await view(true)).clients[0];
    expect(client).not.toHaveProperty('email');
    expect(client).not.toHaveProperty('due');
    const payment = {
      action: 'payment',
      id: target,
      version: 1,
      amount: '10',
      method: 'Cash',
      reference: 'ABC-451',
    };
    expect(await run(payment, true)).toHaveProperty('error');
    expect(await role('Billing manager', 4)).toHaveProperty('id');
    expect(await run(payment, true)).toHaveProperty('id');
    expect((await view(true)).clients[0]?.due).toBe('139.00');
    expect(await role('Support executive', 5)).toHaveProperty('id');
    expect(
      await run(
        { action: 'support', subject: 'Review', priority: 'Normal', id: target, version: 2 },
        true,
      ),
    ).toHaveProperty('id');
    expect((await view(true)).tickets).toHaveLength(1);
    expect(await role('Technical administrator', 6)).toHaveProperty('id');
    expect(await view(true)).toMatchObject({ clients: [], tickets: [], team: [], history: [] });
    await expect(app.query('select operation from platform.subscription_events')).rejects.toThrow();
  } finally {
    await close();
  }
}, 120000);
