import { randomUUID as id } from 'node:crypto';
import { COMPANY_ID_HEADER, dhakaBspDefaults, TENANT_ID_HEADER } from '@erp/contracts';
import { withTenantTransaction } from '@erp/database';
import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import { startEditionApi, startEditionDatabase } from './edition-rehearsal-fixture';

const tenantId = '019b4a00-0faa-7000-8000-000000004868';
const companyId = '019b4a00-0faa-7000-8001-000000004868';
const grants = [
  'platform.company.read',
  'platform.branch.read',
  'travel.master.read',
  'travel.master.manage',
  'travel.reporting.read',
  'travel.ticketing.read',
];

// Provision only within this test's disposable database. The tenant and
// company assignments must both be verified on every staff command.
async function addLocalAdministrator(migrate: Pool, runtime: Pool) {
  const subject = id();
  const user = id();
  const role = id();
  const db = await migrate.connect();
  try {
    await db.query('BEGIN');
    await db.query(
      "SELECT platform.bootstrap_upsert_user_access($1,'Dev admin','bd-admin@bd.serimechan.localhost',false,'supabase',$2,$3,$4,null,'company_admin','company',$5,$6,$7,$8,$9,$10)",
      [user, subject, tenantId, companyId, id(), id(), id(), id(), id(), id()],
    );
    await db.query("SELECT set_config('app.internal_privileged_tenant_id',$1,true)", [tenantId]);
    await withTenantTransaction(runtime, { tenantId, scopeLevel: 'tenant' }, async (app) => {
      await app.query(
        "INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,updated_at) VALUES($1,$2,'bd_workspace_administrator','Test operator','tenant',false,now())",
        [role, tenantId],
      );
      const permissions = [
        'identity.role.create',
        'identity.role.assign',
        'identity.role.update',
        'identity.user.invite',
        'identity.invitation.cancel',
        'platform.company.update',
        'travel.master.read',
      ];
      const installed = await app.query(
        'INSERT INTO platform.role_permissions(role_id,permission_id) SELECT $1,id FROM platform.permissions WHERE code=ANY($2::text[]) AND is_implemented',
        [role, permissions],
      );
      expect(installed.rowCount).toBe(permissions.length);
    });
    await db.query(
      "INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,status,updated_at) VALUES($1,$2,$3,$4,'tenant','active',now())",
      [id(), tenantId, user, role],
    );
    const installer = await db.query<{ id: string }>(
      "SELECT id FROM platform.roles WHERE tenant_id=$1 AND code='subscriber_operations'",
      [tenantId],
    );
    await db.query('COMMIT');
    const installerId = installer.rows[0]?.id;
    if (!installerId) throw new Error('Missing disposable installer role');
    return { subject, user, role, installer: installerId };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

// Mirror the isolated development installer's non-posting role, without its
// local database or identity service. Only a synthetic subject is provisioned.
async function provision(migrate: Pool) {
  const subject = id(),
    actor = id(),
    assigned = id(),
    role = id();
  const db = await migrate.connect();
  try {
    await db.query('BEGIN');
    await db.query(
      "SELECT platform.bootstrap_upsert_tenant_hierarchy($1,'bd-development','Bangladesh Development','Asia/Dhaka',$2::jsonb)",
      [
        tenantId,
        JSON.stringify([
          {
            id: companyId,
            code: 'BD-DAC',
            legalName: 'Synthetic Dhaka',
            registrationNumber: 'TEST-DAC',
            baseCurrency: 'BDT',
            timezone: 'Asia/Dhaka',
            branches: [
              { id: '019b4a00-0faa-7000-8002-000000004868', code: 'DAC', name: 'Dhaka HQ' },
            ],
          },
        ]),
      ],
    );
    await db.query(
      "SELECT platform.bootstrap_upsert_user_access($1,'Synthetic BD','bd@example.invalid',false,'supabase',$2,$3,$4,null,'management_viewer','company',$5,$6,$7,$8,$9,$10)",
      [actor, subject, tenantId, companyId, id(), id(), id(), id(), assigned, id()],
    );
    await db.query("SELECT set_config('app.internal_privileged_tenant_id',$1,true)", [tenantId]);
    expect(
      (
        await db.query(
          "UPDATE platform.role_assignments SET status='revoked',updated_at=now() WHERE tenant_id=$1 AND id=$2 AND company_id=$3 AND user_id=$4",
          [tenantId, assigned, companyId, actor],
        )
      ).rowCount,
    ).toBe(1);
    await db.query(
      "INSERT INTO platform.roles(id,tenant_id,code,name,scope_level,is_system,updated_at) VALUES($1,$2,'subscriber_operations','BD directory and reports','company',false,now())",
      [role, tenantId],
    );
    expect(
      (
        await db.query(
          'INSERT INTO platform.role_permissions(role_id,permission_id) SELECT $1,id FROM platform.permissions WHERE code=ANY($2::text[]) AND is_implemented',
          [role, grants],
        )
      ).rowCount,
    ).toBe(grants.length);
    await db.query(
      "INSERT INTO platform.role_assignments(id,tenant_id,user_id,role_id,scope_level,company_id,status,updated_at) VALUES($1,$2,$3,$4,'company',$5,'active',now())",
      [id(), tenantId, actor, role, companyId],
    );
    await db.query(
      "INSERT INTO platform.company_editions(id,tenant_id,company_id,edition) VALUES($1,$2,$3,'BD')",
      [id(), tenantId, companyId],
    );
    await db.query('COMMIT');
    return { subject, actor };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

it('allows scoped Dhaka directory saves only in AAL2 records mode and rejects financial commands', async () => {
  const fixture = await startEditionDatabase('seri_bd_development');
  try {
    const { subject, actor } = await provision(fixture.migrate);
    const { api, token } = await startEditionApi(fixture);
    try {
      const headers = {
        authorization: 'Bearer ' + (await token(subject, 'aal2')),
        [TENANT_ID_HEADER]: tenantId,
        [COMPANY_ID_HEADER]: companyId,
      };
      const records = { ...headers, 'x-bd-mode': 'records' };
      vi.stubEnv('ERP_BD_LOCAL_WORKSPACE', '0');
      const prefix = '/api/v1/travel/ticketing/';
      const url = prefix + 'masters';
      const sector = {
        operationId: id(),
        kind: 'sector',
        code: 'DAC-CGP',
        name: 'Dhaka to Chattogram',
      };
      const create = { method: 'POST', url, payload: sector } as const;
      expect((await api.inject({ ...create, headers })).statusCode).toBe(403);
      expect(
        (
          await api.inject({
            ...create,
            headers: { ...records, authorization: 'Bearer ' + (await token(subject, 'aal1')) },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (await api.inject({ ...create, headers: { ...records, [COMPANY_ID_HEADER]: id() } }))
          .statusCode,
      ).toBe(403);
      vi.stubEnv('ERP_BD_RECORDS', '0');
      expect((await api.inject({ ...create, headers: records })).statusCode).toBe(403);
      vi.stubEnv('ERP_BD_RECORDS', '1');
      for (const entry of [
        sector,
        { operationId: id(), kind: 'carrier', code: 'XY', name: 'Synthetic Air' },
      ]) {
        const result = await api.inject({ method: 'POST', url, headers: records, payload: entry });
        expect(result.statusCode).toBe(201);
        const created = result.json<{ id: string }>();
        const edit = {
          ...entry,
          name: entry.name + ' edited',
          id: created.id,
          operationId: id(),
          expectedVersion: 1,
        };
        const saved = await api.inject({ method: 'PATCH', url, headers: records, payload: edit });
        expect(saved.statusCode).toBe(200);
        const list = await api.inject({
          method: 'GET',
          url: url + '?kind=' + entry.kind,
          headers: records,
        });
        expect(list.statusCode).toBe(200);
        expect(list.json<unknown>()).toMatchObject([
          { id: created.id, name: edit.name, code: entry.code, version: 2 },
        ]);
      }
      const blocked = await api.inject({
        method: 'POST',
        url: prefix + 'documents',
        headers: records,
        payload: { operationId: id(), draft: {} },
      });
      expect(blocked.statusCode).toBe(403);
      const calendar = '/api/v1/operations/calendar';
      const range = calendar + '?from=2027-05-01&to=2027-05-20';
      expect((await api.inject({ method: 'GET', url: range, headers: records })).statusCode).toBe(
        403,
      );
      vi.stubEnv('ERP_BD_LOCAL_WORKSPACE', '1');
      // The shared Agent and Customer screens use these Master Entry paths,
      // including actor-only reconciliation, without any HQ rehearsal grant.
      const lower = { ...records, authorization: 'Bearer ' + (await token(subject, 'aal1')) };
      const parties = url + '/routine/parties';
      for (const kind of ['agent', 'direct']) {
        const entry = {
          method: 'POST',
          url: parties,
          payload: {
            kind,
            name: 'Synthetic ' + kind,
            code: 'TEST-' + kind.toUpperCase(),
            termsDays: 30,
            creditLimit: null,
            operationId: id(),
            expectedProfileVersion: 0,
            profile: { email: kind + '@example.invalid' },
          },
        } as const;
        expect((await api.inject({ ...entry, headers })).statusCode).toBe(403);
        expect((await api.inject({ ...entry, headers: lower })).statusCode).toBe(403);
        const saved = await api.inject({ ...entry, headers: records });
        expect(saved.statusCode).toBe(201);
        const partyId = saved.json<{ id: string }>().id;
        const profile = { method: 'GET', url: parties + '/' + partyId + '/profile' } as const;
        expect((await api.inject({ ...profile, headers: lower })).statusCode).toBe(403);
        expect((await api.inject({ ...profile, headers: records })).json()).toMatchObject({
          version: 1,
          profile: entry.payload.profile,
        });
        const edit = {
          ...entry.payload,
          id: partyId,
          operationId: id(),
          expectedProfileVersion: 1,
          profile: { email: kind + '-edited@example.invalid' },
        };
        const updated = await api.inject({ ...entry, headers: records, payload: edit });
        expect(updated.statusCode).toBe(201);
        expect((await api.inject({ ...profile, headers: records })).json()).toMatchObject({
          version: 2,
          profile: edit.profile,
        });
        const reconcile = {
          method: 'GET',
          url: url + '/routine/operations/' + edit.operationId,
        } as const;
        expect((await api.inject({ ...reconcile, headers: lower })).statusCode).toBe(403);
        expect((await api.inject({ ...reconcile, headers: records })).json()).toMatchObject({
          outcome: 'committed',
          id: partyId,
        });
      }
      const reminder = {
        method: 'POST',
        url: calendar,
        payload: {
          operationId: id(),
          kind: 'task',
          title: 'Check local time',
          notes: '',
          dueDate: '2027-05-10',
          assigneeId: actor,
          billId: null,
          state: 'open',
          remind: true,
          reminderDays: [1],
        },
      } as const;
      const outsideRecords = await api.inject({ ...reminder, headers });
      expect(outsideRecords.statusCode).toBe(403);
      expect(outsideRecords.json()).toMatchObject({ code: 'EDITION_ACCESS_DENIED' });
      const stepUp = await api.inject({
        ...reminder,
        headers: lower,
      });
      expect(stepUp.statusCode).toBe(403);
      expect(stepUp.json()).toMatchObject({ code: 'MFA_ASSURANCE_REQUIRED' });
      const savedReminder = await api.inject({ ...reminder, headers: records });
      expect(savedReminder.statusCode).toBe(200);
      const listed = await api.inject({ method: 'GET', url: range, headers: records });
      expect(listed.statusCode).toBe(200);
      const [item] = listed.json<{
        items: { id: string; reminders: { scheduledAt: string }[] }[];
      }>().items;
      expect(item?.id).toBe(savedReminder.json<{ id: string }>().id);
      // 09:00 Dhaka, two hours later than the Kuala Lumpur slot.
      expect(new Date(item?.reminders[0]?.scheduledAt ?? '').toISOString()).toBe(
        '2027-05-09T03:00:00.000Z',
      );
      // The workspace flag cannot grant a directory user ticket costs or enable the worker relay.
      const noCost = await api.inject({
        method: 'GET',
        url: prefix + 'vouchers',
        headers: records,
      });
      expect(noCost.statusCode).toBe(403);
      expect(noCost.json()).toMatchObject({ code: 'INSUFFICIENT_PERMISSIONS' });
      expect(
        (
          await api.inject({
            method: 'POST',
            url: calendar + '/worker/claim',
            headers: records,
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
      const counts = await withTenantTransaction(
        fixture.migrate,
        { scopeLevel: 'company', tenantId, companyId, actorId: actor },
        (db) =>
          db.query(
            `SELECT accounting.journal_company_scope($1,$2) AS scoped,
            (SELECT count(*)::int FROM accounting.journal_entries WHERE tenant_id=$1 AND company_id=$2) AS journals,
            (SELECT count(*)::int FROM travel.ticket_documents WHERE tenant_id=$1 AND company_id=$2) AS tickets`,
            [tenantId, companyId],
          ),
      );
      expect(counts.rows).toEqual([{ scoped: true, journals: 0, tickets: 0 }]);
    } finally {
      await api.close();
    }
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await fixture.close();
  }
}, 180_000);

it('respects the installed Dhaka test policy, required roles and restoring verification', async () => {
  const fixture = await startEditionDatabase('seri_bd_development');
  try {
    const staff = await provision(fixture.migrate);
    const admin = await addLocalAdministrator(fixture.migrate, fixture.app);
    vi.stubEnv('ERP_BD_LOCAL_WORKSPACE', '1');
    const { api, token } = await startEditionApi(fixture);
    try {
      const base = {
        [TENANT_ID_HEADER]: tenantId,
        [COMPANY_ID_HEADER]: companyId,
        'x-bd-mode': 'records',
      };
      const headers = { ...base, authorization: 'Bearer ' + (await token(staff.subject, 'aal1')) };
      const owner = { ...base, authorization: 'Bearer ' + (await token(admin.subject, 'aal1')) };
      const policy = {
        method: 'PATCH',
        url: '/api/v1/workspace-authenticator',
        headers: owner,
        payload: { mode: 'on', version: 1, reason: 'Restore protection', verifyDraftPeriods: true },
      } as const;
      const create = {
        method: 'POST',
        headers,
        url: '/api/v1/travel/ticketing/masters/routine/parties',
        payload: {
          kind: 'agent',
          operationId: id(),
          name: 'Synthetic password test',
          code: 'TEST-PWD',
          creditLimit: null,
          termsDays: 30,
          expectedProfileVersion: 0,
          profile: { email: 'test@example.invalid' },
        },
      } as const;
      expect((await api.inject(create)).json()).toMatchObject({ code: 'MFA_ASSURANCE_REQUIRED' });
      await withTenantTransaction(
        fixture.migrate,
        { scopeLevel: 'company', tenantId, companyId, actorId: admin.user },
        (db) =>
          db.query(
            "INSERT INTO config.workspace_authenticator_settings(tenant_id,administrator_id,mode,verify_draft_periods) VALUES ($1,$2,'off',false)",
            [tenantId, admin.user],
          ),
      );
      const permissions = await api.inject({
        method: 'GET',
        url: '/api/v1/me/permissions',
        headers,
      });
      expect(permissions.json()).toMatchObject({
        mfaLevel: 'aal1',
        authenticator: {
          mode: 'off',
          localTransactionTest: true,
          installationAdministrator: false,
        },
      });
      expect((await api.inject({ ...policy, headers })).statusCode).toBe(403);
      const spoof = { ...policy.payload, localTransactionTest: true };
      expect((await api.inject({ ...policy, payload: spoof })).statusCode).toBe(403);
      expect(
        (await api.inject({ ...create, headers: { ...headers, 'x-bd-mode': 'walkthrough' } }))
          .statusCode,
      ).toBe(403);
      const saved = await api.inject(create);
      expect(saved.statusCode).toBe(201);
      const profile = {
        method: 'GET',
        url: create.url + '/' + saved.json<{ id: string }>().id + '/profile',
        headers,
      } as const;
      expect((await api.inject(profile)).json()).toMatchObject({
        version: 1,
        profile: create.payload.profile,
      });
      const change = {
        ...create,
        payload: {
          ...create.payload,
          operationId: id(),
          id: saved.json<{ id: string }>().id,
          expectedProfileVersion: 1,
          profile: { email: 'updated@example.invalid' },
        },
      };
      expect((await api.inject(change)).statusCode).toBe(201);
      expect((await api.inject(profile)).json()).toMatchObject({
        version: 2,
        profile: change.payload.profile,
      });
      expect((await api.inject(policy)).json()).toMatchObject({ mode: 'on', version: 2 });
      expect((await api.inject(profile)).json()).toMatchObject({ code: 'MFA_ASSURANCE_REQUIRED' });
      expect((await api.inject(create)).json()).toMatchObject({ code: 'MFA_ASSURANCE_REQUIRED' });
    } finally {
      await api.close();
    }
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await fixture.close();
  }
}, 180_000);

it('isolates company templates, requires step-up and captures Dhaka invitations locally', async () => {
  const fixture = await startEditionDatabase('seri_bd_development');
  try {
    const staff = await provision(fixture.migrate);
    const admin = await addLocalAdministrator(fixture.migrate, fixture.app);
    const { api, token } = await startEditionApi(fixture);
    try {
      const tenant = {
        authorization: 'Bearer ' + (await token(admin.subject, 'aal2')),
        [TENANT_ID_HEADER]: tenantId,
        'x-bd-mode': 'records',
      };
      const company = { ...tenant, [COMPANY_ID_HEADER]: companyId };
      const settings = '/api/v1/integrations/bsp/settings';
      const feed = {
        ...dhakaBspDefaults,
        publisher: 'TEST',
        feed: 'SAMPLE',
        agency: 'SYNTHETIC',
        source: 'legacy:SYNTHETIC',
        host: 'example.invalid',
        port: 22,
        directory: '/statements',
        suffix: '.csv',
        fingerprint: 'SHA256:' + 'a'.repeat(43),
        authMode: 'private-key',
        completion: 'unverified',
        encryption: 'none',
        pollSeconds: 300,
        overlapDays: 7,
      };
      const configure = {
        method: 'PATCH',
        url: settings,
        headers: company,
        payload: { config: feed, version: 0 },
      } as const;
      const viewFeed = { method: 'GET', url: settings, headers: company } as const;
      const url = '/api/v1/roles';
      const payload = {
        name: 'Directory reader',
        scopeLevel: 'company',
        permissionCodes: ['travel.master.read'],
      };
      const create = { method: 'POST', url, payload, headers: tenant } as const;
      vi.stubEnv('ERP_BD_LOCAL_WORKSPACE', '0');
      expect((await api.inject(create)).statusCode).toBe(403);
      expect((await api.inject(viewFeed)).statusCode).toBe(403);
      expect((await api.inject(configure)).statusCode).toBe(403);
      vi.stubEnv('ERP_BD_LOCAL_WORKSPACE', '1');
      expect((await api.inject({ ...configure, headers: tenant })).statusCode).toBe(403);
      for (const [subject, assurance] of [
        [staff.subject, 'aal2'],
        [admin.subject, 'aal1'],
      ] as const) {
        const headers = {
          ...company,
          authorization: 'Bearer ' + (await token(subject, assurance)),
        };
        expect((await api.inject({ ...configure, headers })).statusCode).toBe(403);
      }
      for (const patch of [
        { enabled: true },
        { parser: 'synthetic-v1' },
        { secretRef: 'BSP_SFTP_OTHER' },
      ]) {
        const changed = { version: 0, config: { ...feed, ...patch } };
        expect((await api.inject({ ...configure, payload: changed })).statusCode).toBe(403);
      }
      expect((await api.inject(viewFeed)).json()).toMatchObject({ config: null, version: 0 });
      expect((await api.inject(configure)).statusCode).toBe(200);
      expect((await api.inject(viewFeed)).json()).toMatchObject({
        config: feed,
        version: 1,
        attempts: [{ channel: 'settings', status: 'disabled' }],
        lastIntake: null,
      });
      expect((await api.inject(configure)).statusCode).toBe(409);
      for (const suffix of ['worker/claim', 'retry', 'manual']) {
        expect(
          (
            await api.inject({
              method: 'POST',
              url: '/api/v1/integrations/bsp/' + suffix,
              headers: company,
              payload: {},
            })
          ).statusCode,
        ).toBe(403);
      }
      const access = await api.inject({
        method: 'GET',
        url: '/api/v1/me/permissions',
        headers: tenant,
      });
      expect(access.statusCode).toBe(200);
      expect(access.json()).toMatchObject({
        activeScope: { tenantId, scopeLevel: 'tenant', companyId: null },
        permissions: expect.arrayContaining(['identity.role.create', 'identity.role.update']),
      });
      for (const endpoint of ['roles', 'users', 'me/tenants', 'permissions', 'companies']) {
        expect(
          (await api.inject({ method: 'GET', url: '/api/v1/' + endpoint, headers: tenant }))
            .statusCode,
        ).toBe(403);
      }
      for (const headers of [
        company,
        { ...tenant, [TENANT_ID_HEADER]: '' },
        { ...tenant, 'x-bd-mode': 'walkthrough' },
        { ...tenant, authorization: 'Bearer ' + (await token(staff.subject, 'aal2')) },
      ])
        expect((await api.inject({ ...create, headers })).statusCode).toBe(403);
      for (const extra of [
        { scopeLevel: 'tenant' },
        { scopeLevel: 'branch' },
        { companyId },
        { code: 'subscriber_operations' },
      ]) {
        expect(
          (await api.inject({ ...create, payload: { ...payload, ...extra } })).statusCode,
        ).toBe(403);
      }
      const aal1 = { ...tenant, authorization: 'Bearer ' + (await token(admin.subject, 'aal1')) };
      const step = await api.inject({ ...create, headers: aal1 });
      expect(step.json()).toMatchObject({ code: 'MFA_ASSURANCE_REQUIRED' });
      const created = await api.inject(create);
      expect(created.statusCode).toBe(201);
      const role = created.json<{ id: string; version: number }>();
      const edit = {
        method: 'PATCH',
        headers: tenant,
        payload: { version: role.version, name: 'Edited reader' },
      } as const;
      for (const protectedRole of [admin.role, admin.installer]) {
        expect(protectedRole).toBeTruthy();
        expect((await api.inject({ ...edit, url: url + '/' + protectedRole })).statusCode).toBe(
          404,
        );
      }
      const updated = await api.inject({ ...edit, url: url + '/' + role.id });
      expect(updated.statusCode).toBe(200);
      expect(updated.json()).toMatchObject({ name: 'Edited reader', scopeLevel: 'company' });
      const invite = {
        method: 'POST',
        url: '/api/v1/invitations',
        headers: company,
        payload: {
          email: 'local-staff@example.invalid',
          companyId,
          scopeLevel: 'company',
          roleId: role.id,
        },
      } as const;
      expect((await api.inject({ ...invite, headers: tenant })).statusCode).toBe(403);
      expect(
        (await api.inject({ ...invite, payload: { ...invite.payload, companyId: id() } }))
          .statusCode,
      ).toBe(403);
      const invitation = await api.inject(invite);
      expect(invitation.statusCode).toBe(201);
      expect(invitation.json()).toMatchObject({ providerSyncStatus: 'local_captured', companyId });
      const cancel = await api.inject({
        method: 'POST',
        headers: company,
        url: invite.url + '/' + invitation.json<{ id: string }>().id + '/cancel',
        payload: {},
      });
      expect(cancel.statusCode).toBe(200);
      expect(cancel.json()).toMatchObject({ status: 'cancelled' });
      expect(
        (
          await api.inject({
            method: 'POST',
            headers: company,
            url: '/api/v1/users/' + staff.actor + '/password-reset',
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
    } finally {
      await api.close();
    }
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await fixture.close();
  }
}, 180_000);
