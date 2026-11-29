import { Injectable } from '@nestjs/common';
import type {
  ApproveExchangeRateRequest,
  CreateExchangeRateRequest,
  ExchangeRateConvertQuery,
  ExchangeRateDto,
  ExchangeRateListQuery,
  OffsetPaginatedResult,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import {
  calculateReciprocalRate,
  convertAmountWithExchangeRate,
  FinancialMathError,
  parsePositiveExchangeRate,
  SAME_CURRENCY_EXCHANGE_RATE,
} from '@erp/financial-math';
import { evaluateFinancialConfigApprovalPolicy } from '@erp/permissions';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import { toIsoDateString } from '../../shared/domain/accounting-policies';
import {
  FinancialConfigAuditWriter,
  rethrowAccountingDbError,
} from '../../shared/infrastructure/financial-config-audit.writer';
import type {
  ExchangeRateConversionResultDto,
  ExchangeRateRepositoryPort,
} from '../application/exchange-rate.port';

@Injectable()
export class PrismaExchangeRateRepository implements ExchangeRateRepositoryPort {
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

  private mapRate(r: {
    id: string;
    tenantId: string;
    companyId: string;
    sourceCurrencyCode: string;
    targetCurrencyCode: string;
    rate: Prisma.Decimal;
    quotationConvention: 'direct';
    effectiveDate: Date;
    rateType: 'spot' | 'closing' | 'average' | 'iata_roe' | 'bank_contract';
    source: string;
    status: 'draft' | 'approved' | 'superseded';
    isImmutable: boolean;
    createdByUserId: string;
    approvedByUserId: string | null;
    approvedAt: Date | null;
    notes: string | null;
    version: number;
    createdAt: Date;
  }): ExchangeRateDto {
    const rateStr = parsePositiveExchangeRate(r.rate.toFixed(10));
    const reciprocalRate = calculateReciprocalRate(rateStr, 'half_up', 10);
    return {
      id: r.id,
      tenantId: r.tenantId,
      companyId: r.companyId,
      sourceCurrencyCode: r.sourceCurrencyCode.trim(),
      targetCurrencyCode: r.targetCurrencyCode.trim(),
      rate: rateStr,
      reciprocalRate,
      quotationConvention: r.quotationConvention,
      effectiveDate: toIsoDateString(r.effectiveDate),
      rateType: r.rateType,
      source: r.source,
      status: r.status,
      isImmutable: r.isImmutable,
      createdByUserId: r.createdByUserId,
      approvedByUserId: r.approvedByUserId,
      approvedAt: r.approvedAt ? r.approvedAt.toISOString() : null,
      notes: r.notes,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async listRates(
    ctx: ResolvedCompanyAccountingContext,
    query: ExchangeRateListQuery,
  ): Promise<OffsetPaginatedResult<ExchangeRateDto>> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const where: Prisma.ExchangeRateWhereInput = {
        tenantId: ctx.tenantId,
        companyId: ctx.companyId,
        ...(query.sourceCurrencyCode ? { sourceCurrencyCode: query.sourceCurrencyCode } : {}),
        ...(query.targetCurrencyCode ? { targetCurrencyCode: query.targetCurrencyCode } : {}),
        ...(query.rateType ? { rateType: query.rateType } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.fromDate || query.toDate
          ? {
              effectiveDate: {
                ...(query.fromDate ? { gte: new Date(`${query.fromDate}T00:00:00Z`) } : {}),
                ...(query.toDate ? { lte: new Date(`${query.toDate}T00:00:00Z`) } : {}),
              },
            }
          : {}),
      };

      const [total, rows] = await Promise.all([
        tx.exchangeRate.count({ where }),
        tx.exchangeRate.findMany({
          where,
          orderBy: [{ effectiveDate: 'desc' }, { createdAt: 'desc' }],
          skip: (query.page - 1) * query.limit,
          take: query.limit,
        }),
      ]);

      return {
        items: rows.map((r) => this.mapRate(r)),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit)),
        },
      };
    });
  }

  async createRate(
    ctx: ResolvedCompanyAccountingContext,
    input: CreateExchangeRateRequest,
  ): Promise<ExchangeRateDto> {
    let normalizedRate: string;
    try {
      normalizedRate = parsePositiveExchangeRate(input.rate);
    } catch (err) {
      throw new DomainRuleViolationError({
        statusCode: 422,
        slug: 'invalid-exchange-rate',
        code: err instanceof FinancialMathError ? err.code : 'INVALID_EXCHANGE_RATE',
        message: err instanceof Error ? err.message : 'Invalid exchange rate decimal value.',
      });
    }

    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        // Verify BOTH source & target currencies are enabled for this legal company (or base currency)
        const [company, enabledCurrencies] = await Promise.all([
          tx.company.findFirst({
            where: { tenantId: ctx.tenantId, id: ctx.companyId },
            select: { baseCurrency: true },
          }),
          tx.companyCurrency.findMany({
            where: {
              tenantId: ctx.tenantId,
              companyId: ctx.companyId,
              status: 'active',
              currencyCode: { in: [input.sourceCurrencyCode, input.targetCurrencyCode] },
            },
            select: { currencyCode: true },
          }),
        ]);

        const enabledSet = new Set(enabledCurrencies.map((c) => c.currencyCode.trim()));
        if (company) {
          enabledSet.add(company.baseCurrency.trim());
        }

        if (!enabledSet.has(input.sourceCurrencyCode)) {
          throw new DomainRuleViolationError({
            statusCode: 422,
            slug: 'currency-not-enabled',
            code: 'COMPANY_CURRENCY_DISABLED',
            message: `Source currency "${input.sourceCurrencyCode}" is not enabled for this legal company.`,
          });
        }
        if (!enabledSet.has(input.targetCurrencyCode)) {
          throw new DomainRuleViolationError({
            statusCode: 422,
            slug: 'currency-not-enabled',
            code: 'COMPANY_CURRENCY_DISABLED',
            message: `Target currency "${input.targetCurrencyCode}" is not enabled for this legal company.`,
          });
        }

        const created = await tx.exchangeRate.create({
          data: {
            tenantId: ctx.tenantId,
            companyId: ctx.companyId,
            sourceCurrencyCode: input.sourceCurrencyCode,
            targetCurrencyCode: input.targetCurrencyCode,
            rate: new Prisma.Decimal(normalizedRate),
            quotationConvention: input.quotationConvention,
            effectiveDate: new Date(`${input.effectiveDate}T00:00:00Z`),
            rateType: input.rateType,
            source: input.source,
            status: 'draft',
            isImmutable: false,
            createdByUserId: ctx.actorUserId,
            notes: input.notes ?? null,
          },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'exchange_rate',
          entityId: created.id,
          action: 'exchange_rate.created',
          newValues: {
            sourceCurrencyCode: input.sourceCurrencyCode,
            targetCurrencyCode: input.targetCurrencyCode,
            rate: normalizedRate,
            effectiveDate: input.effectiveDate,
            rateType: input.rateType,
            source: input.source,
            status: 'draft',
          },
          reason: input.notes ?? 'Manual historical exchange rate entered',
          correlationId: ctx.correlationId,
        });

        return this.mapRate(created);
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to create exchange rate record.');
    }
  }

  async approveRate(
    ctx: ResolvedCompanyAccountingContext,
    rateId: string,
    input: ApproveExchangeRateRequest,
  ): Promise<ExchangeRateDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        const existing = await tx.exchangeRate.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId, id: rateId },
        });
        if (!existing) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'exchange-rate-not-found',
            code: 'EXCHANGE_RATE_NOT_FOUND',
            message: 'Exchange rate record not found within this legal company.',
          });
        }
        if (existing.version !== input.version) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'version-conflict',
            code: 'OPTIMISTIC_LOCK_CONFLICT',
            message: 'Exchange rate was modified concurrently; refresh and retry.',
          });
        }
        if (existing.status !== 'draft') {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'exchange-rate-not-draft',
            code: 'EXCHANGE_RATE_ALREADY_FINALISED',
            message: `Exchange rate is already "${existing.status}" and cannot be re-approved.`,
          });
        }

        const sod = evaluateFinancialConfigApprovalPolicy({
          makerUserId: existing.createdByUserId,
          approverUserId: ctx.actorUserId,
          mfaVerified: ctx.mfaLevel === 'aal2',
          operation: 'exchange_rate_approval',
        });
        if (!sod.allowed) {
          throw new DomainRuleViolationError({
            statusCode: 403,
            slug: 'sod-violation',
            code: sod.code ?? 'SOD_SELF_APPROVAL_PROHIBITED',
            message: sod.reason ?? 'Exchange rate preparer cannot approve their own rate entry.',
          });
        }

        const updated = await tx.exchangeRate.update({
          where: { id: existing.id },
          data: {
            status: 'approved',
            isImmutable: true,
            approvedByUserId: ctx.actorUserId,
            approvedAt: new Date(),
            version: { increment: 1 },
          },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'exchange_rate',
          entityId: updated.id,
          action: 'exchange_rate.approved',
          previousValues: { status: 'draft', isImmutable: false },
          newValues: {
            status: 'approved',
            isImmutable: true,
            approvedByUserId: ctx.actorUserId,
            rate: updated.rate.toFixed(10),
          },
          reason: input.reason,
          correlationId: ctx.correlationId,
        });

        return this.mapRate(updated);
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to approve exchange rate record.');
    }
  }

  async convertPreview(
    ctx: ResolvedCompanyAccountingContext,
    query: ExchangeRateConvertQuery,
  ): Promise<ExchangeRateConversionResultDto> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const [profile, targetCurrency] = await Promise.all([
        tx.companyFinancialProfile.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
          select: {
            monetaryRoundingMode: true,
            configurationStatus: true,
            currentPolicyVersion: true,
          },
        }),
        tx.currency.findFirst({
          where: { code: query.targetCurrencyCode, status: 'active' },
          select: { minorUnitScale: true },
        }),
      ]);

      if (!targetCurrency) {
        throw new DomainRuleViolationError({
          statusCode: 422,
          slug: 'invalid-currency',
          code: 'INVALID_CURRENCY_CODE',
          message: `Target currency "${query.targetCurrencyCode}" is not a valid active ISO 4217 currency.`,
        });
      }

      const roundingMode = profile?.monetaryRoundingMode ?? 'half_up';
      const approvedPolicyVersion =
        profile?.configurationStatus === 'approved' ? profile.currentPolicyVersion : null;

      // Explicit same-currency rate-of-one policy (Section 12)
      if (query.sourceCurrencyCode === query.targetCurrencyCode) {
        const conv = convertAmountWithExchangeRate({
          amount: query.amount,
          sourceCurrency: query.sourceCurrencyCode,
          targetCurrency: query.targetCurrencyCode,
          exchangeRate: SAME_CURRENCY_EXCHANGE_RATE,
          targetMinorUnitScale: targetCurrency.minorUnitScale,
          roundingMode,
        });
        return {
          amount: query.amount,
          sourceCurrencyCode: query.sourceCurrencyCode,
          targetCurrencyCode: query.targetCurrencyCode,
          effectiveDate: query.effectiveDate,
          rateType: query.rateType,
          exchangeRateId: null,
          policyVersion: approvedPolicyVersion,
          appliedRate: SAME_CURRENCY_EXCHANGE_RATE,
          usedInverse: false,
          targetMinorUnitScale: targetCurrency.minorUnitScale,
          roundingMode,
          convertedAmount: conv.convertedAmount,
          unroundedProduct: conv.unroundedProduct,
        };
      }

      const effectiveDateObj = new Date(`${query.effectiveDate}T00:00:00Z`);
      const directRate = await tx.exchangeRate.findFirst({
        where: {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          sourceCurrencyCode: query.sourceCurrencyCode,
          targetCurrencyCode: query.targetCurrencyCode,
          rateType: query.rateType,
          status: 'approved',
          effectiveDate: { lte: effectiveDateObj },
        },
        orderBy: { effectiveDate: 'desc' },
      });

      let appliedRate: string | null = directRate
        ? parsePositiveExchangeRate(directRate.rate.toFixed(10))
        : null;
      let resolvedRateId: string | null = directRate ? directRate.id : null;
      let usedInverse = false;

      if (!appliedRate && query.allowInverse) {
        const inverseRate = await tx.exchangeRate.findFirst({
          where: {
            tenantId: ctx.tenantId,
            companyId: ctx.companyId,
            sourceCurrencyCode: query.targetCurrencyCode,
            targetCurrencyCode: query.sourceCurrencyCode,
            rateType: query.rateType,
            status: 'approved',
            effectiveDate: { lte: effectiveDateObj },
          },
          orderBy: { effectiveDate: 'desc' },
        });
        if (inverseRate) {
          appliedRate = calculateReciprocalRate(
            parsePositiveExchangeRate(inverseRate.rate.toFixed(10)),
            roundingMode,
            10,
          );
          resolvedRateId = inverseRate.id;
          usedInverse = true;
        }
      }

      if (!appliedRate) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'exchange-rate-not-found',
          code: 'EXCHANGE_RATE_NOT_FOUND',
          message: `No approved ${query.rateType} exchange rate found for ${query.sourceCurrencyCode}/${query.targetCurrencyCode} on or before ${query.effectiveDate}.`,
        });
      }

      const conv = convertAmountWithExchangeRate({
        amount: query.amount,
        sourceCurrency: query.sourceCurrencyCode,
        targetCurrency: query.targetCurrencyCode,
        exchangeRate: appliedRate,
        targetMinorUnitScale: targetCurrency.minorUnitScale,
        roundingMode,
      });

      return {
        amount: query.amount,
        sourceCurrencyCode: query.sourceCurrencyCode,
        targetCurrencyCode: query.targetCurrencyCode,
        effectiveDate: query.effectiveDate,
        rateType: query.rateType,
        exchangeRateId: resolvedRateId,
        policyVersion: approvedPolicyVersion,
        appliedRate: conv.effectiveRate,
        usedInverse,
        targetMinorUnitScale: targetCurrency.minorUnitScale,
        roundingMode,
        convertedAmount: conv.convertedAmount,
        unroundedProduct: conv.unroundedProduct,
      };
    });
  }
}
