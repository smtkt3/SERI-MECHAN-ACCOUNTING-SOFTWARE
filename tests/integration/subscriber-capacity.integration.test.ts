import { randomUUID as id } from 'node:crypto';
import { withTenantTransaction } from '@erp/database';
import {
  platformDefaults,
  subscriptionOverviewSchema,
  subscriptionRequestSchema,
} from '@erp/contracts';
import { expect, it } from 'vitest';
import { startEditionDatabase } from './edition-rehearsal-fixture';

it('locks agency limits, preserves reservations and independently restricts staff and uploads on the subscriber baseline', async () => {
  const { app, migrate, close } = await startEditionDatabase('seri_subscriber_capacity');
  try {
    const operator = { tenantId: id(), actorId: id(), scopeLevel: 'tenant' } as const;
    const subject = id(),
      ownerSubject = id(),
      staff = id(),
      second = id();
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
    for (const actor of [staff, second])
      await migrate.query(
        "SELECT platform.bootstrap_upsert_user_access($1,$2,$3,false,'supabase',$4,$5,$6,null,'management_viewer','company',$7,$8,$9,$10,$11,$12)",
        [
          actor,
          actor === staff ? 'Alex' : 'Lee',
          actor + '@example.invalid',
          id(),
          tenantId,
          companyId,
          id(),
          id(),
          id(),
          id(),
          id(),
          id(),
        ],
      );
    const access = (actorId: string) =>
      withTenantTransaction(
        app,
        { tenantId, companyId, actorId },
        async (db) =>
          (await db.query<{ state: string }>('SELECT platform.subscription_access() AS state'))
            .rows[0]?.state,
      );
    const insert = (pending: boolean, digest: string, size: number) =>
      withTenantTransaction(app, { tenantId, companyId, actorId: owner }, (db) =>
        db.query(
          pending
            ? "INSERT INTO integration.bsp_attempts(id,tenant_id,company_id,feed_version,config,actor,channel,name,digest,size,status,at) VALUES($1,$2,$3,1,'{}',$6,'manual','test.csv',$4,$5,'storage-pending',now())"
            : 'INSERT INTO integration.bsp_raw_objects(id,tenant_id,company_id,digest,size,created_at) VALUES($1,$2,$3,$4,$5,now())',
          [id(), tenantId, companyId, digest.repeat(64), size, ...(pending ? [owner] : [])],
        ),
      );
    for (const digest of '012345') await insert(false, digest, 150000);
    await insert(true, 'b', 150000);
    expect((await browse('usage', 'Capacity alerts')).businesses[0]?.usage).toMatchObject({
      staff: 3,
      branches: 1,
      fileBytes: 900000,
      reservedBytes: 150000,
    });
    const change = {
      action: 'capacity',
      id: tenantId,
      version: 2,
      seats: 10,
      branches: 2,
      storageMiB: 14305,
      uploadsPaused: true,
      staffPaused: false,
      reason: 'Agency request',
    };
    await expect(run(change, id(), undefined, 'aal1')).rejects.toMatchObject({ code: '42501' });
    expect((await run({ ...change, seats: 2 }))?.error).toMatch(/usage/);
    expect((await run({ ...change, storageMiB: 1 }))?.error).toMatch(/pending/);
    expect(
      (
        await run({
          action: 'terms',
          id: tenantId,
          version: 2,
          ...billing,
          ...terms,
          storageMiB: 1,
        })
      )?.error,
    ).toMatch(/pending/);
    const key = id();
    const uploadCheck = () =>
      withTenantTransaction(
        app,
        { tenantId, companyId, actorId: owner },
        async (db) =>
          (
            await db.query<{ paused: boolean }>(
              'SELECT platform.subscription_uploads_paused() AS paused',
            )
          ).rows[0]?.paused,
      );
    expect(await uploadCheck()).toBe(false);
    expect(await run(change, key)).toEqual({ id: tenantId });
    expect(await uploadCheck()).toBe(true);
    expect(await run(change, key)).toMatchObject({ replay: true });
    expect((await run(change))?.error).toMatch(/changed/);
    expect((await browse('usage', 'Paused controls')).businesses[0]).toMatchObject({
      ...billing,
      seats: 10,
      branches: 2,
      storageMiB: 14305,
      usage: { uploadsPaused: true },
    });
    expect((await browse('usage', 'Paused controls', other)).businesses).toEqual([]);
    await expect(insert(true, 'b', 150000)).rejects.toThrow(/UPLOADS_PAUSED/);
    await expect(insert(false, 'c', 20000)).rejects.toThrow(/UPLOADS_PAUSED/);
    await insert(false, 'b', 150000);
    expect((await browse('usage')).businesses[0]?.usage).toMatchObject({
      fileBytes: 1050000,
      reservedBytes: 0,
    });
    const members = (await browse('capacityStaff')).staffPage;
    expect(members?.total).toBe(2);
    expect(members?.members.map((x) => x.name)).toEqual(['Alex', 'Lee']);
    const hold = {
      action: 'staffAccess',
      id: tenantId,
      staffId: staff,
      version: 3,
      paused: true,
      reason: 'Leave',
    };
    await expect(run({ ...hold, staffId: owner })).rejects.toMatchObject({ code: '42501' });
    await expect(run({ ...hold, id: other, version: 1 })).rejects.toMatchObject({ code: '42501' });
    expect(await run(hold)).toEqual({ id: tenantId });
    expect(await access(staff)).toBe('blocked');
    expect(await access(second)).toBe('active');
    expect((await browse('capacityStaff')).staffPage?.members[0]).toMatchObject({
      id: staff,
      paused: true,
    });
    const pause = {
      ...change,
      version: 4,
      seats: 3,
      branches: 1,
      storageMiB: 2,
      uploadsPaused: false,
      staffPaused: true,
    };
    expect(await run(pause)).toEqual({ id: tenantId });
    expect(await uploadCheck()).toBe(false);
    expect(await access(owner)).toBe('active');
    expect(await access(second)).toBe('blocked');
    await insert(true, 'c', 20000);
    for (const digest of '6789ae') await insert(true, digest, 150000);
    await expect(insert(true, 'd', 150000)).rejects.toThrow(/FILE_LIMIT/);
    expect(await run({ ...pause, version: 5, staffPaused: false })).toEqual({ id: tenantId });
    expect(await access(second)).toBe('active');
    expect(await access(staff)).toBe('blocked');
    expect(await run({ ...hold, version: 6, paused: false })).toEqual({ id: tenantId });
    expect(await access(staff)).toBe('active');
    const history = await browse('capacityHistory');
    expect(history.events).toHaveLength(6);
    expect(history.events.every((e) => e.actor === 'Test Operator')).toBe(true);
    expect(history.events.every((e) => e.target === tenantId)).toBe(true);
    expect(history.events.find((e) => e.id === key)?.detail).toMatch(
      /3 staff.*10 staff.*15 GB.*Agency request/,
    );
    expect(history.businesses[0]).toMatchObject({
      paid: '0.00',
      ...billing,
      usage: { staff: 3, files: 7 },
    });
    expect((await browse('usage', 'Paused controls')).businesses).toEqual([]);
    const changes = await Promise.all([
      run({ ...pause, version: 7, storageMiB: null }),
      run({ ...change, version: 7 }),
    ]);
    expect(changes.filter((r) => r?.error)).toHaveLength(1);
    expect((await browse('capacityHistory', 'All', tenantId, 2)).events).toEqual([]);
    expect((await browse('usage', 'All', other)).businesses[0]).toMatchObject({
      ...terms,
      version: 1,
    });
    const preferences = {
      ...platformDefaults,
      general: { ...platformDefaults.general, name: 'Office Test' },
      notifications: { ...platformDefaults.notifications, warning: 49 },
      billing: { ...platformDefaults.billing, methods: ['Cash'] },
      email: { ...platformDefaults.email, autoInvite: false, recovery: false },
      subscriptions: {
        ...platformDefaults.subscriptions,
        graceDays: 7,
        trialDays: 28,
        reminderDays: 3,
      },
    };
    const save = {
      action: 'settings',
      preferences,
      reason: 'Review for the new season',
      version: 0,
    };
    const nonce = id();
    await expect(run(save, id(), undefined, 'aal1')).rejects.toMatchObject({ code: '42501' });
    expect((await browse('settings')).settingsVersion).toBe(0);
    expect(await run(save, nonce)).toMatchObject({ id: null });
    expect((await run(save, nonce))?.replay).toBe(true);
    expect((await run(save))?.error).toMatch(/changed/);
    expect(await browse('settings')).toMatchObject({
      settingsVersion: 1,
      preferences,
      revisions: [{ version: 1, actor: 'Test Operator', preferences }],
    });
    expect((await browse('usage', 'Capacity alerts', other)).businesses[0]).toMatchObject({
      ...billing,
      version: 1,
    });
    expect((await browse('usage', 'All', other)).businesses[0]?.graceDays).toBe(0);
    const today = (await browse('settings')).today;
    const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
    const created = await run({
      action: 'create',
      code: 'new-one',
      name: 'Synthetic agency',
      owner: 'Test',
      email: 'newone@example.invalid',
      address: '',
      phone: '',
      registration: '',
      ...terms,
      ...billing,
      end: yesterday,
    });
    expect(created).toMatchObject({ manualInvite: true });
    if (!created?.id) throw Error('Missing agency');
    const agency = created.id;
    expect((await browse('directory', 'New today', agency)).businesses[0]).toMatchObject({
      graceDays: 7,
      version: 1,
    });
    expect(
      await withTenantTransaction(
        app,
        { ...operator, tenantId: agency },
        async (db) =>
          (await db.query<{ access: string }>('select platform.subscription_access() access'))
            .rows[0]?.access,
      ),
    ).toBe('active');
    const pay = { action: 'payment', version: 1, id: agency, reference: 'example', amount: '1.00' };
    expect((await run({ ...pay, method: 'Cheque' }))?.error).toMatch(/method/);
    expect(await run({ ...pay, method: 'Cash' })).toMatchObject({ id: agency });
    expect((await browse('billing', 'All', agency)).events[0]?.detail).toContain('Cash');
    expect(
      subscriptionRequestSchema.safeParse({
        requestId: id(),
        command: { action: 'deliveryResult', id: agency, outcome: 'inviteFailed' },
      }).success,
    ).toBe(false);
    for (const outcome of ['inviteFailed', 'inviteAccepted']) {
      await withTenantTransaction(app, operator, async (db) =>
        db.query("select platform.subscription_console($1,'aal2',$2,$3,$4,null)", [
          subject,
          id(),
          id(),
          { action: 'deliveryResult', id: agency, outcome },
        ]),
      );
      expect((await browse('directory', 'Mail issues', agency)).businesses).toHaveLength(
        outcome === 'inviteFailed' ? 1 : 0,
      );
    }
    const simultaneous = await Promise.all([
      run({ ...save, preferences: platformDefaults, version: 1 }),
      run({
        ...save,
        version: 1,
        preferences: { ...preferences, general: { ...preferences.general, name: 'Another' } },
      }),
    ]);
    expect(simultaneous.filter((x) => x?.error)).toHaveLength(1);
    expect((await browse('settings')).settingsVersion).toBe(2);
    await expect(
      app.query('SELECT preferences FROM platform.subscription_events'),
    ).rejects.toMatchObject({ code: '42501' });
  } finally {
    await close();
  }
}, 180000);
