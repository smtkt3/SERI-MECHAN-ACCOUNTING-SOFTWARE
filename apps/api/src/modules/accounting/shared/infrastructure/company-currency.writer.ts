import type { CompanyCurrencyDto, ConfigureCompanyCurrencyRequest } from '@erp/contracts';
import type { Prisma } from '@erp/database';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import type { ResolvedCompanyAccountingContext } from '../application/company-scope.guard';
import type { FinancialConfigAuditWriter } from './financial-config-audit.writer';

export async function lockCompanyCurrencies(
  tx: Prisma.TransactionClient,
  { tenantId, companyId }: ResolvedCompanyAccountingContext,
): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(
    hashtextextended('config_company_currency:' || ${tenantId} || ':' || ${companyId}, 0)
  )::text`;
}

export async function writeCompanyCurrency(
  tx: Prisma.TransactionClient,
  auditWriter: FinancialConfigAuditWriter,
  ctx: ResolvedCompanyAccountingContext,
  input: ConfigureCompanyCurrencyRequest,
): Promise<CompanyCurrencyDto> {
  await lockCompanyCurrencies(tx, ctx);
  const [company, catalogCur] = await Promise.all([
    tx.company.findFirst({
      where: { tenantId: ctx.tenantId, id: ctx.companyId },
      select: { baseCurrency: true },
    }),
    tx.currency.findFirst({
      where: { code: input.currencyCode, status: 'active' },
    }),
  ]);

  if (!company) {
    throw new DomainRuleViolationError({
      statusCode: 404,
      slug: 'company-not-found',
      code: 'COMPANY_NOT_FOUND',
      message: 'Legal company not found.',
    });
  }
  if (!catalogCur) {
    throw new DomainRuleViolationError({
      statusCode: 422,
      slug: 'invalid-currency',
      code: 'INVALID_CURRENCY_CODE',
      message: `Currency "${input.currencyCode}" is not an active ISO 4217 registry currency.`,
    });
  }

  const isBase = company.baseCurrency.trim() === input.currencyCode;
  if (isBase && (input.status !== 'active' || !input.isTransactionEnabled)) {
    throw new DomainRuleViolationError({
      statusCode: 409,
      slug: 'cannot-disable-base-currency',
      code: 'CANNOT_DISABLE_BASE_CURRENCY',
      message: `Company base currency (${input.currencyCode}) must remain active and transaction-enabled.`,
    });
  }

  const existing = await tx.companyCurrency.findFirst({
    where: {
      tenantId: ctx.tenantId,
      companyId: ctx.companyId,
      currencyCode: input.currencyCode,
    },
  });

  const saved = existing
    ? await tx.companyCurrency.update({
        where: { id: existing.id },
        data: {
          isBaseCurrency: isBase,
          isTransactionEnabled: isBase ? true : input.isTransactionEnabled,
          isSettlementEnabled: input.isSettlementEnabled,
          isReportingEnabled: input.isReportingEnabled,
          status: isBase ? 'active' : input.status,
          version: { increment: 1 },
        },
        include: { currency: true },
      })
    : await tx.companyCurrency.create({
        data: {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          currencyCode: input.currencyCode,
          isBaseCurrency: isBase,
          isTransactionEnabled: isBase ? true : input.isTransactionEnabled,
          isSettlementEnabled: input.isSettlementEnabled,
          isReportingEnabled: input.isReportingEnabled,
          status: isBase ? 'active' : input.status,
        },
        include: { currency: true },
      });

  await auditWriter.recordInTransaction(tx, {
    tenantId: ctx.tenantId,
    companyId: ctx.companyId,
    actorUserId: ctx.actorUserId,
    actorSubject: ctx.actorSubject,
    entityType: 'company_currency',
    entityId: saved.id,
    action: existing ? 'company_currency.updated' : 'company_currency.enabled',
    previousValues: existing
      ? {
          status: existing.status,
          isTransactionEnabled: existing.isTransactionEnabled,
          isSettlementEnabled: existing.isSettlementEnabled,
          isReportingEnabled: existing.isReportingEnabled,
        }
      : null,
    newValues: {
      currencyCode: saved.currencyCode.trim(),
      isBaseCurrency: saved.isBaseCurrency,
      status: saved.status,
      isTransactionEnabled: saved.isTransactionEnabled,
      isSettlementEnabled: saved.isSettlementEnabled,
      isReportingEnabled: saved.isReportingEnabled,
    },
    reason: input.reason,
    correlationId: ctx.correlationId,
  });

  return {
    id: saved.id,
    tenantId: saved.tenantId,
    companyId: saved.companyId,
    currencyCode: saved.currencyCode.trim(),
    currencyName: saved.currency.name,
    symbol: saved.currency.symbol,
    minorUnitScale: saved.currency.minorUnitScale,
    isBaseCurrency: saved.isBaseCurrency,
    isTransactionEnabled: saved.isTransactionEnabled,
    isSettlementEnabled: saved.isSettlementEnabled,
    isReportingEnabled: saved.isReportingEnabled,
    status: saved.status,
    version: saved.version,
  };
}
