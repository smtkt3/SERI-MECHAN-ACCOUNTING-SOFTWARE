import { Injectable } from '@nestjs/common';
import type {
  CompanyCurrencyDto,
  ConfigureCompanyCurrencyRequest,
  CurrencyCatalogDto,
} from '@erp/contracts';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import {
  FinancialConfigAuditWriter,
  rethrowAccountingDbError,
} from '../../shared/infrastructure/financial-config-audit.writer';
import type { CurrencyRepositoryPort } from '../application/currency.port';

@Injectable()
export class PrismaCurrencyRepository implements CurrencyRepositoryPort {
  constructor(
    private readonly db: DatabaseLifecycleService,
    private readonly auditWriter: FinancialConfigAuditWriter,
  ) {}

  private toScope(ctx: ResolvedCompanyAccountingContext) {
    return {
      tenantId: ctx.tenantId,
      companyId: ctx.companyId,
      scopeLevel: 'company' as const,
      actorId: ctx.actorUserId,
    };
  }

  async listCatalog(): Promise<readonly CurrencyCatalogDto[]> {
    const prisma = this.db.getPrismaClient();
    if (!prisma) {
      throw new DomainRuleViolationError({
        statusCode: 503,
        slug: 'database-unavailable',
        code: 'DATABASE_UNAVAILABLE',
        message: 'Database is unavailable.',
      });
    }
    const rows = await prisma.currency.findMany({ orderBy: { code: 'asc' } });
    return rows.map((r) => ({
      code: r.code.trim(),
      numericCode: r.numericCode.trim(),
      name: r.name,
      symbol: r.symbol,
      minorUnitScale: r.minorUnitScale,
      status: r.status,
      sourceStandard: r.sourceStandard,
      catalogVersion: r.catalogVersion,
    }));
  }

  async listCompanyCurrencies(
    ctx: ResolvedCompanyAccountingContext,
  ): Promise<readonly CompanyCurrencyDto[]> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const rows = await tx.companyCurrency.findMany({
        where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
        include: { currency: true },
        orderBy: [{ isBaseCurrency: 'desc' }, { currencyCode: 'asc' }],
      });
      return rows.map((r) => ({
        id: r.id,
        tenantId: r.tenantId,
        companyId: r.companyId,
        currencyCode: r.currencyCode.trim(),
        currencyName: r.currency.name,
        symbol: r.currency.symbol,
        minorUnitScale: r.currency.minorUnitScale,
        isBaseCurrency: r.isBaseCurrency,
        isTransactionEnabled: r.isTransactionEnabled,
        isSettlementEnabled: r.isSettlementEnabled,
        isReportingEnabled: r.isReportingEnabled,
        status: r.status,
        version: r.version,
      }));
    });
  }

  async configureCompanyCurrency(
    ctx: ResolvedCompanyAccountingContext,
    input: ConfigureCompanyCurrencyRequest,
  ): Promise<CompanyCurrencyDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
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

        await this.auditWriter.recordInTransaction(tx, {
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
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to configure company currency.');
    }
  }
}
