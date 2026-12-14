import { Injectable } from '@nestjs/common';
import type {
  ApproveExchangeRateRequest,
  CreateExchangeRateRequest,
  ExchangeRateConvertQuery,
  ExchangeRateDto,
  ExchangeRateListQuery,
  OffsetPaginatedResult,
  CreateReceiptExchangeRateRequest,
  ReceiptExchangeRateDto,
  ReceiptExchangeRateListQuery,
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
  lockCompanyCurrencies,
  writeCompanyCurrency,
} from '../../shared/infrastructure/company-currency.writer';
import {
  FinancialConfigAuditWriter,
  rethrowAccountingDbError,
} from '../../shared/infrastructure/financial-config-audit.writer';
import type {
  ExchangeRateConversionResultDto,
  ExchangeRateRepositoryPort,
} from '../application/exchange-rate.port';

function normalizeEnteredRate(value: string): string {
  try {
    return parsePositiveExchangeRate(value);
  } catch (err) {
    throw new DomainRuleViolationError({
      statusCode: 422,
      slug: 'invalid-exchange-rate',
      code: err instanceof FinancialMathError ? err.code : 'INVALID_EXCHANGE_RATE',
      message: err instanceof Error ? err.message : 'Invalid exchange rate decimal value.',
      fieldErrors: [
        {
          field: 'rate',
          code: 'INVALID_EXCHANGE_RATE',
          message: 'Enter a positive exchange rate.',
        },
      ],
    });
  }
}

function mapReceiptRate(row: {
  id: string;
  sourceCurrencyCode: string;
  targetCurrencyCode: string;
  rate: Prisma.Decimal;
  effectiveDate: Date;
  createdAt: Date;
}): ReceiptExchangeRateDto {
  return {
    id: row.id,
    sourceCurrencyCode: row.sourceCurrencyCode,
    targetCurrencyCode: row.targetCurrencyCode,
    rate: row.rate.toFixed(10),
    effectiveDate: toIsoDateString(row.effectiveDate),
    createdAt: row.createdAt.toISOString(),
  };
}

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

  async listReceiptRates(
    ctx: ResolvedCompanyAccountingContext,
    query: ReceiptExchangeRateListQuery,
  ): Promise<OffsetPaginatedResult<ReceiptExchangeRateDto>> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const where: Prisma.ReceiptExchangeRateWhereInput = {
        tenantId: ctx.tenantId,
        companyId: ctx.companyId,
        sourceCurrencyCode: query.sourceCurrencyCode,
        targetCurrencyCode: query.targetCurrencyCode,
        ...(query.toDate && { effectiveDate: { lte: new Date(query.toDate + 'T00:00:00Z') } }),
      };
      const [total, rows] = await Promise.all([
        tx.receiptExchangeRate.count({ where }),
        tx.receiptExchangeRate.findMany({
          where,
          orderBy: [{ effectiveDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
          skip: (query.page - 1) * query.limit,
          take: query.limit,
        }),
      ]);
      return {
        items: rows.map(mapReceiptRate),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit)),
        },
      };
    });
  }

  async saveReceiptRate(
    ctx: ResolvedCompanyAccountingContext,
    input: CreateReceiptExchangeRateRequest,
  ): Promise<ReceiptExchangeRateDto> {
    const rate = normalizeEnteredRate(input.rate);
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        await lockCompanyCurrencies(tx, ctx);
        const active = await tx.currency.findMany({
          where: {
            code: { in: [input.sourceCurrencyCode, input.targetCurrencyCode] },
            status: 'active',
          },
          select: { code: true },
        });
        const invalid = (['sourceCurrencyCode', 'targetCurrencyCode'] as const).find(
          (field) => !active.some(({ code }) => code === input[field]),
        );
        if (invalid) {
          const message = 'Choose an active currency.';
          throw new DomainRuleViolationError({
            statusCode: 422,
            slug: 'invalid-currency',
            code: 'INVALID_CURRENCY_CODE',
            message,
            fieldErrors: [{ field: invalid, code: 'INVALID_CURRENCY_CODE', message }],
          });
        }
        const saved = mapReceiptRate(
          await tx.receiptExchangeRate.create({
            data: {
              tenantId: ctx.tenantId,
              companyId: ctx.companyId,
              sourceCurrencyCode: input.sourceCurrencyCode,
              targetCurrencyCode: input.targetCurrencyCode,
              effectiveDate: new Date(input.effectiveDate + 'T00:00:00Z'),
              rate,
              createdByUserId: ctx.actorUserId,
            },
          }),
        );
        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'receipt_exchange_rate',
          entityId: saved.id,
          action: 'receipt_exchange_rate.saved',
          newValues: { ...saved },
          correlationId: ctx.correlationId,
        });
        return saved;
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to save the receipt exchange rate.');
    }
  }

  async createRate(
    ctx: ResolvedCompanyAccountingContext,
    input: CreateExchangeRateRequest,
  ): Promise<ExchangeRateDto> {
    const normalizedRate = normalizeEnteredRate(input.rate);

    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        if (input.enableReportingCurrencies) await lockCompanyCurrencies(tx, ctx);
        const [company, configuredCurrencies] = await Promise.all([
          tx.company.findFirst({
            where: { tenantId: ctx.tenantId, id: ctx.companyId },
            select: { baseCurrency: true },
          }),
          tx.companyCurrency.findMany({
            where: {
              tenantId: ctx.tenantId,
              companyId: ctx.companyId,
              currencyCode: { in: [input.sourceCurrencyCode, input.targetCurrencyCode] },
            },
            select: {
              currencyCode: true,
              status: true,
              isTransactionEnabled: true,
              isSettlementEnabled: true,
            },
          }),
        ]);

        const configured = new Map(
          configuredCurrencies.map((currency) => [currency.currencyCode.trim(), currency]),
        );
        const enabledSet = new Set(
          configuredCurrencies
            .filter((currency) => currency.status === 'active')
            .map((currency) => currency.currencyCode.trim()),
        );
        if (company) enabledSet.add(company.baseCurrency.trim());

        if (input.enableReportingCurrencies) {
          for (const code of [input.sourceCurrencyCode, input.targetCurrencyCode]) {
            if (enabledSet.has(code)) continue;
            const existing = configured.get(code);
            await writeCompanyCurrency(tx, this.auditWriter, ctx, {
              currencyCode: code,
              isTransactionEnabled: existing?.isTransactionEnabled ?? false,
              isSettlementEnabled: existing?.isSettlementEnabled ?? false,
              isReportingEnabled: true,
              status: 'active',
              reason: 'Reporting currency enabled with manual exchange rate entry',
            });
            enabledSet.add(code);
          }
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
          passwordAssuranceAllowed:
            ctx.mfaLevel === 'aal1' && ctx.workspaceAuthenticator?.mode === 'off',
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
