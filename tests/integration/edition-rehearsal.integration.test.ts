import { createHash, randomUUID as id } from 'node:crypto';
import { editionRehearsalOverviewSchema } from '@erp/contracts';
import { withTenantTransaction } from '@erp/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEditionRehearsal } from './edition-rehearsal-fixture';

type Rehearsal = Awaited<ReturnType<typeof startEditionRehearsal>>;
const accessSql = 'SELECT platform.subscription_access() AS access';
const marker = 'SELECT platform.edition_rehearsal_enabled($1,$2) AS enabled';
const business = (edition: string) => ({
  action: 'create',
  edition,
  code: 'demo-' + edition.toLowerCase(),
  name: 'Synthetic ' + edition,
  owner: 'Synthetic Owner',
  phone: '',
  address: '',
  registration: '',
  email: edition.toLowerCase() + '@example.invalid',
  branchName: 'Test HQ',
  plan: 'Test',
  cycle: 'Monthly',
  price: '10.00',
  seats: 4,
  branches: 2,
  storageMiB: 2,
  trial: false,
  start: '2000-01-01',
  end: '2099-12-31',
});

describe('Disposable MY and BD subscription lifecycle through the restricted console', () => {
  let app: Rehearsal['app'];
  let migrate: Rehearsal['migrate'];
  let operator: Rehearsal['operator'];
  let operatorSubject: string;
  let close: Rehearsal['close'] | undefined;

  function call(
    cmd: Record<string, unknown>,
    opts: { newSubject?: string; key?: string; assurance?: string } = {},
  ) {
    return withTenantTransaction(app, operator, async (db) => {
      const result = await db.query<{ result: unknown }>(
        'SELECT platform.subscription_console($1,$2,$3,$4,$5,$6) AS result',
        [
          operatorSubject,
          opts.assurance ?? 'aal2',
          opts.key ?? id(),
          createHash('sha256').update(JSON.stringify(cmd)).digest('hex'),
          cmd,
          opts.newSubject ?? null,
        ],
      );
      return result.rows[0]?.result;
    });
  }

  const browse = async () =>
    editionRehearsalOverviewSchema.parse(
      await call({
        action: 'browse',
        query: { page: 1, search: '', filter: 'All', view: 'overview' },
      }),
    );

  beforeAll(async () => {
    ({ app, migrate, operator, operatorSubject, close } = await startEditionRehearsal());
    await call({
      action: 'plan',
      name: 'Test',
      monthly: '10.00',
      yearly: '100.00',
      seats: 4,
      branches: 2,
      storageMiB: 2,
      version: 0,
    });
  }, 180_000);

  afterAll(async () => {
    await close?.();
  });

  it('requires the dedicated operator, matching subject, tenant scope and AAL2', async () => {
    await withTenantTransaction(app, operator, async (db) => {
      expect((await db.query(marker, [operatorSubject, 'aal2'])).rows).toEqual([{ enabled: true }]);
      expect((await db.query(marker, [operatorSubject, 'aal1'])).rows).toEqual([
        { enabled: false },
      ]);
      expect((await db.query(marker, [id(), 'aal2'])).rows).toEqual([{ enabled: false }]);
    });
    expect((await app.query(marker, [operatorSubject, 'aal2'])).rows).toEqual([{ enabled: false }]);
    await expect(call(business('BD'), { assurance: 'aal1' })).rejects.toMatchObject({
      code: '42501',
    });
    await expect(call({ ...business('BD'), email: 'blocked@example.com' })).rejects.toMatchObject({
      code: '23514',
    });
    expect(await call(business('XX'))).toMatchObject({ error: expect.any(String) });
    expect((await browse()).businesses).toEqual([]);
  });

  it('uses the subscriber calendar at the Dhaka and Kuala Lumpur midnight boundary', async () => {
    const result = await migrate.query(
      `SELECT platform.edition_rehearsal_day('{"edition":"MY"}','2026-12-15 17:00Z')::text AS my,
               platform.edition_rehearsal_day('{"edition":"BD"}','2026-12-15 17:00Z')::text AS bd`,
    );
    expect(result.rows).toEqual([{ my: '2026-12-16', bd: '2026-12-15' }]);
  });

  it.each(['BD', 'MY'])(
    'provisions, activates, suspends, expires and renews %s without creating financial entries',
    async (edition) => {
      const key = id();
      const created = await call(business(edition), { key });
      expect(created).toMatchObject({ id: expect.any(String) });
      expect(await call(business(edition), { key })).toMatchObject({ replay: true });
      const current = async () => {
        const row = (await browse()).businesses.find((b) => b.edition === edition);
        if (!row) throw new Error('Missing subscriber');
        return row;
      };
      const b = await current();
      expect(b).toMatchObject({
        status: 'Active',
        usage: { staff: 0, branches: 1 },
        price: '10.00',
        linked: false,
      });
      const invite = { action: 'invite', id: b.id, version: b.version };
      expect(await call(invite)).toMatchObject({ email: b.email, login: b.login });
      const owner = id();
      expect(await call(invite, { newSubject: owner })).toMatchObject({ id: b.id });
      const profile = await app.query<{
        p: {
          user: { id: string; isPlatformAdmin: boolean };
          roleAssignments: { permissions: string[] }[];
        };
      }>("SELECT platform.resolve_user_memberships('supabase',$1) AS p", [owner]);
      const auth = profile.rows[0]?.p;
      if (!auth) throw new Error('Missing owner');
      expect(auth.user.isPlatformAdmin).toBe(false);
      expect(auth.roleAssignments).toHaveLength(edition === 'BD' ? 1 : 2);
      for (const r of auth.roleAssignments)
        expect(r).toMatchObject({
          tenantId: b.id,
          companyId: b.companyId,
          scopeLevel: 'company',
          status: 'active',
        });
      const permissions = [...new Set(auth.roleAssignments.flatMap((r) => r.permissions))].sort();
      if (edition === 'BD') {
        expect(permissions).toEqual([
          'platform.branch.read',
          'platform.company.read',
          'travel.master.manage',
          'travel.master.read',
          'travel.reporting.read',
          'travel.ticketing.read',
        ]);
      } else {
        const rows = await app.query<{ code: string }>(
          "SELECT code FROM platform.permissions WHERE is_implemented AND scope_level IN ('company','branch')",
        );
        // ADR-038 fixes the initial grants at 23 company/branch permissions plus
        // tenant.read on company_admin and 50 reviewed additions. Under ADR-046
        // payroll preparation, approval and settlement need independent grants.
        const payroll = ['payroll.run.prepare', 'payroll.run.approve', 'payroll.run.release'];
        const sizes = auth.roleAssignments.map((role) => role.permissions.length);
        expect(sizes.sort((a, b) => a - b)).toEqual([24, 50]);
        expect(permissions).toHaveLength(74);
        expect(permissions.filter((code) => code.startsWith('payroll.'))).toEqual([]);
        // Keep exact catalogue equality so any new permission still requires review.
        expect([...permissions, ...payroll].sort()).toEqual(
          [...rows.rows.map((r) => r.code), 'platform.tenant.read'].sort(),
        );
      }
      const scope = { tenantId: b.id, companyId: b.companyId, actorId: auth.user.id };
      await withTenantTransaction(app, scope, async (db) => {
        const result =
          await db.query(`SELECT c.base_currency,c.timezone,e.edition FROM platform.company_editions e
      JOIN platform.companies c ON (c.tenant_id,c.id)=(e.tenant_id,e.company_id)`);
        expect(result.rows).toEqual([
          {
            edition,
            base_currency: edition === 'BD' ? 'BDT' : 'MYR',
            timezone: edition === 'BD' ? 'Asia/Dhaka' : 'Asia/Kuala_Lumpur',
          },
        ]);
        expect((await db.query(marker, [operatorSubject, 'aal2'])).rows).toEqual([
          { enabled: false },
        ]);
      });
      const check = async (status: string, access: string) => {
        expect((await current()).status).toBe(status);
        const listed = editionRehearsalOverviewSchema
          .parse(await call({ action: 'list' }))
          .businesses.find((row) => row.id === b.id);
        expect(listed).toMatchObject({ edition, status, linked: true });
        expect((await withTenantTransaction(app, scope, (db) => db.query(accessSql))).rows).toEqual(
          [{ access }],
        );
      };
      const change = async (data: Record<string, unknown>) => {
        const { version } = await current();
        expect(await call({ id: b.id, version, ...data })).toMatchObject({ id: b.id });
      };
      await check('Active', 'active');
      await change({ action: 'suspend', reason: 'Synthetic test' });
      await check('Suspended', 'blocked');
      expect(await call({ ...invite, version: (await current()).version })).toMatchObject({
        error: expect.any(String),
      });
      await change({ action: 'resume' });
      await check('Active', 'active');
      await change({
        action: 'terms',
        start: '2000-01-01',
        end: '2000-02-01',
        seats: 4,
        branches: 2,
        price: '0.00',
        trial: true,
        plan: 'Test',
        cycle: 'Monthly',
      });
      await check('Expired', 'read');
      await change({ action: 'renew', end: '2099-12-31' });
      await check('Active', 'active');
      await withTenantTransaction(migrate, scope, async (db) => {
        const empty = await db.query(
          `SELECT accounting.journal_company_scope($1,$2) AS scoped,
          (SELECT count(*)::int FROM accounting.journal_entries WHERE tenant_id=$1 AND company_id=$2) AS journals,
          (SELECT count(*)::int FROM travel.ticket_documents WHERE tenant_id=$1 AND company_id=$2) AS tickets`,
          [b.id, b.companyId],
        );
        expect(empty.rows).toEqual([{ scoped: true, journals: 0, tickets: 0 }]);
      });
    },
  );

  it('keeps negotiated Agency Custom terms independent for each business', async () => {
    const plan = 'Agency Custom';
    expect(
      await call({
        action: 'plan',
        name: plan,
        monthly: '0.00',
        yearly: '0.00',
        seats: 1,
        branches: 1,
        storageMiB: null,
        version: 0,
      }),
    ).toMatchObject({ id: null });
    expect((await browse()).plans).toContainEqual(expect.objectContaining({ name: plan }));

    const first = {
      ...business('MY'),
      code: 'custom-first',
      email: 'custom-first@example.invalid',
      plan,
      price: '349.00',
      seats: 10,
      branches: 2,
      storageMiB: 14305,
    };
    const second = {
      ...first,
      code: 'custom-second',
      email: 'custom-second@example.invalid',
      price: '4990.00',
      cycle: 'Yearly',
      seats: 25,
      branches: 4,
      storageMiB: 47684,
    };
    for (const command of [first, second]) {
      expect(await call(command)).toMatchObject({ id: expect.any(String) });
    }
    const agreement = async (code: string) => {
      const row = (await browse()).businesses.find((item) => item.code === code);
      if (!row) throw Error('Missing custom subscription');
      return row;
    };
    const saved = await agreement(first.code);
    expect(saved).toMatchObject({
      plan,
      price: first.price,
      seats: first.seats,
      branches: first.branches,
      storageMiB: first.storageMiB,
    });
    expect(
      await call({
        action: 'terms',
        id: saved.id,
        version: saved.version,
        plan,
        cycle: 'Monthly',
        price: '379.00',
        start: saved.start,
        end: saved.end,
        trial: false,
        seats: 12,
        branches: 2,
        storageMiB: 14305,
      }),
    ).toMatchObject({ id: saved.id });
    expect(await agreement(first.code)).toMatchObject({ price: '379.00', seats: 12 });
    expect(await agreement(second.code)).toMatchObject({
      plan,
      cycle: 'Yearly',
      price: second.price,
      seats: second.seats,
      branches: second.branches,
      storageMiB: second.storageMiB,
    });
  });
});
