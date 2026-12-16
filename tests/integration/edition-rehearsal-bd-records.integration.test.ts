import { randomUUID as id } from 'node:crypto';
import { COMPANY_ID_HEADER, TENANT_ID_HEADER } from '@erp/contracts';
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
