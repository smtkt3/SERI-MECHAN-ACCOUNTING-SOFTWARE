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
import { writeCompanyCurrency } from '../../shared/infrastructure/company-currency.writer';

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
        return writeCompanyCurrency(tx, this.auditWriter, ctx, input);
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to configure company currency.');
    }
  }
}
