import { randomUUID } from 'node:crypto';
import { parseEnv } from '../../packages/config/src/env.schema';
import { createManagedPgPool, withTenantTransaction } from '@erp/database';
import { describe, expect, it } from 'vitest';
import { ApiConfigService } from '../../apps/api/src/config/api-config.service';
import { DatabaseLifecycleService } from '../../apps/api/src/core/database/database-lifecycle.service';
import { PrismaCloseReviewRepository } from '../../apps/api/src/modules/accounting/close-review/infrastructure/prisma-close-review.repository';
import { startEditionDatabase } from './edition-rehearsal-fixture';

describe('period close reviews in PostgreSQL', () => {
  it('records independent sign-off in MYR and BDT and invalidates it when the ledger moves', async () => {
    const fixture = await startEditionDatabase('seri_edition_rehearsal');
    const admin = createManagedPgPool({
      connectionString: fixture.container.getConnectionUri(),
      environment: 'test',
      applicationName: 'period-close-review-seed',
      maxConnections: 2,
      connectTimeoutMs: 5000,
    });
    const runtime = new DatabaseLifecycleService(
      new ApiConfigService(
        parseEnv({
          NODE_ENV: 'test',
          DATABASE_URL: fixture.runtimeUrl,
        }),
      ),
    );
    try {
      const repo = new PrismaCloseReviewRepository(runtime);
      const maker = randomUUID(),
        checker = randomUUID();
      await admin.query(
        "INSERT INTO platform.users (id,display_name,status,updated_at) VALUES ($1,'Synthetic maker','active',now()),($2,'Synthetic reviewer','active',now())",
        [maker, checker],
      );

      for (const currency of ['MYR', 'BDT']) {
        const tenantId = randomUUID(),
          companyId = randomUUID(),
          period = randomUUID(),
          year = randomUUID();
        await fixture.migrate.query(
          "SELECT platform.bootstrap_upsert_tenant_hierarchy($1,$2,'Close test','UTC',$3::jsonb)",
          [
            tenantId,
            'close-' + currency.toLowerCase(),
            JSON.stringify([
              {
                id: companyId,
                code: 'TEST',
                legalName: 'Test ' + currency,
                baseCurrency: currency,
                timezone: 'UTC',
                branches: [],
              },
            ]),
          ],
        );
        const scope = {
          tenantId,
          companyId,
          actorUserId: maker,
          actorSubject: randomUUID(),
          correlationId: randomUUID(),
          mfaLevel: 'aal2' as const,
          roleCodes: [],
        };
        const dbScope = { tenantId, companyId, scopeLevel: 'company' as const, actorId: maker };
        await withTenantTransaction(fixture.app, dbScope, async (client) => {
          await client.query(
            "INSERT INTO accounting.financial_years(id,tenant_id,company_id,code,name,start_date,end_date,status,updated_at) VALUES($1,$2,$3,'FY2026','FY2026','2026-01-01','2026-12-31','open',now())",
            [year, tenantId, companyId],
          );
          await client.query(
            "INSERT INTO accounting.accounting_periods(id,tenant_id,company_id,financial_year_id,period_number,code,name,start_date,end_date,status,updated_at) VALUES($1,$2,$3,$4,12,'P12','December','2026-12-01','2026-12-31','open',now())",
            [period, tenantId, companyId, year],
          );
        });
        await expect(repo.read(scope, period)).resolves.toBeNull();
        const draft = {
          expectedRevision: 0,
          ledgerVersion: '0',
          periodVersion: 1,
          checklist: {
            coverage: 'Bank statement references',
            timing: 'Reviewed pending deposits',
            tax: 'Tax reviewer record',
          },
          evidence: [],
        };
        const attempts = await Promise.allSettled([
          repo.save(scope, period, draft),
          repo.save(scope, period, draft),
        ]);
        expect(attempts.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
        await expect(repo.approve(scope, period, { expectedRevision: 1 })).rejects.toThrow(
          /independent finance reviewer/i,
        );
        await expect(
          repo.approve({ ...scope, actorUserId: checker }, period, { expectedRevision: 1 }),
        ).resolves.toMatchObject({
          revision: 2,
          preparedBy: maker,
          reviewedBy: checker,
          current: true,
        });
        await expect(repo.read({ ...scope, companyId: randomUUID() }, period)).rejects.toThrow(
          /ordinary period/i,
        );
        await expect(
          withTenantTransaction(fixture.app, dbScope, async (client) => {
            await client.query(
              'UPDATE accounting.period_close_reviews SET revision = revision + 10',
            );
          }),
        ).rejects.toMatchObject({ code: '42501' });
        await admin.query(
          'INSERT INTO accounting.company_ledger_versions (tenant_id,company_id,version) VALUES ($1,$2,1)',
          [tenantId, companyId],
        );
        await expect(repo.read(scope, period)).resolves.toMatchObject({
          current: false,
          reviewedBy: checker,
        });
        await expect(repo.save(scope, period, { ...draft, expectedRevision: 2 })).rejects.toThrow(
          /changed/i,
        );
      }
    } finally {
      await Promise.all([admin.end(), runtime.onModuleDestroy()]);
      await fixture.close();
    }
  }, 120_000);
});
