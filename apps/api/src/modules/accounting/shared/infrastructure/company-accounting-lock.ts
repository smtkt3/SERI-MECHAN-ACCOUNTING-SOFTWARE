import { Prisma } from '@erp/database';
import type { ResolvedCompanyAccountingContext } from '../application/company-scope.guard';

export async function lockCompanyAccounting(
  tx: Prisma.TransactionClient,
  ctx: ResolvedCompanyAccountingContext,
  resource: 'accounting_coa' | 'accounting_calendar',
): Promise<void> {
  const key = `${resource}:${ctx.tenantId}:${ctx.companyId}`;
  await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}
