import { Injectable } from '@nestjs/common';
import type {
  AccountingPolicyVersionDto,
  ApproveFinancialConfigurationRequest,
  CompanyFinancialProfileDto,
  ControlAccountPurpose,
  FinancialConfigAuditEventDto,
  FinancialConfigAuditQuery,
  FinancialConfigurationReadinessDto,
  OffsetPaginatedResult,
  ReadinessCheckItemDto,
  SubmitFinancialConfigurationRequest,
  UpdateFinancialConfigurationRequest,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import { evaluateFinancialConfigApprovalPolicy } from '@erp/permissions';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import { toIsoDateString } from '../../shared/domain/accounting-policies';
import {
  FinancialConfigAuditWriter,
  rethrowAccountingDbError,
} from '../../shared/infrastructure/financial-config-audit.writer';
import type { FinancialConfigurationRepositoryPort } from '../application/financial-configuration.port';

const REQUIRED_TRAVEL_CONTROL_PURPOSES: readonly ControlAccountPurpose[] = [
  'trade_receivables',
  'trade_payables',
  'agent_wallet_liabilities',
  'customer_advances',
  'iata_bsp_payable',
  'direct_airline_payable',
  'airline_deposits',
  'retained_earnings',
];

@Injectable()
export class PrismaFinancialConfigurationRepository implements FinancialConfigurationRepositoryPort {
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

  private mapPolicyVersion(v: {
    id: string;
    policyVersion: number;
    status: 'draft' | 'pending_approval' | 'approved' | 'superseded';
    effectiveFrom: Date;
    effectiveTo: Date | null;
    accountingFramework: 'unconfigured' | 'mpers' | 'mfrs';
    baseCurrencyCode: string;
    reportingCurrencyCode: string | null;
    monetaryRoundingMode: 'half_up' | 'half_even';
    fxRatePolicy:
      | 'unconfigured'
      | 'spot_daily'
      | 'bnm_middle'
      | 'iata_roe'
      | 'monthly_average'
      | 'contract_custom';
    principalVsAgentPolicy:
      'unconfigured' | 'agent_net_commission' | 'principal_gross' | 'hybrid_by_product_line';
    policyPayload: Prisma.JsonValue;
    changeReason: string | null;
    createdByUserId: string;
    approvedByUserId: string | null;
    approvedAt: Date | null;
    professionalApprovalRef: string | null;
    createdAt: Date;
  }): AccountingPolicyVersionDto {
    return {
      id: v.id,
      policyVersion: v.policyVersion,
      status: v.status,
      effectiveFrom: toIsoDateString(v.effectiveFrom),
      effectiveTo: v.effectiveTo ? toIsoDateString(v.effectiveTo) : null,
      accountingFramework: v.accountingFramework,
      baseCurrencyCode: v.baseCurrencyCode.trim(),
      reportingCurrencyCode: v.reportingCurrencyCode ? v.reportingCurrencyCode.trim() : null,
      monetaryRoundingMode: v.monetaryRoundingMode,
      fxRatePolicy: v.fxRatePolicy,
      principalVsAgentPolicy: v.principalVsAgentPolicy,
      policyPayload:
        v.policyPayload && typeof v.policyPayload === 'object' && !Array.isArray(v.policyPayload)
          ? v.policyPayload
          : {},
      changeReason: v.changeReason,
      createdByUserId: v.createdByUserId,
      approvedByUserId: v.approvedByUserId,
      approvedAt: v.approvedAt ? v.approvedAt.toISOString() : null,
      professionalApprovalRef: v.professionalApprovalRef,
      createdAt: v.createdAt.toISOString(),
    };
  }

  private async loadProfileDtoInTx(
    tx: Prisma.TransactionClient,
    ctx: ResolvedCompanyAccountingContext,
    autoCreateIfMissing: boolean,
  ): Promise<CompanyFinancialProfileDto> {
    const company = await tx.company.findFirst({
      where: { tenantId: ctx.tenantId, id: ctx.companyId },
      select: { id: true, baseCurrency: true, timezone: true },
    });
    if (!company) {
      throw new DomainRuleViolationError({
        statusCode: 404,
        slug: 'company-not-found',
        code: 'COMPANY_NOT_FOUND',
        message: 'Legal company was not found within authorised scope.',
      });
    }

    let profile = await tx.companyFinancialProfile.findFirst({
      where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
      include: { policyVersions: { orderBy: { policyVersion: 'desc' } } },
    });

    if (!profile && autoCreateIfMissing) {
      profile = await tx.companyFinancialProfile.create({
        data: {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          createdByUserId: ctx.actorUserId,
          updatedByUserId: ctx.actorUserId,
        },
        include: { policyVersions: { orderBy: { policyVersion: 'desc' } } },
      });

      await this.auditWriter.recordInTransaction(tx, {
        tenantId: ctx.tenantId,
        companyId: ctx.companyId,
        actorUserId: ctx.actorUserId,
        actorSubject: ctx.actorSubject,
        entityType: 'company_financial_profile',
        entityId: profile.id,
        action: 'financial_profile.initialized',
        policyVersion: profile.currentPolicyVersion,
        newValues: {
          baseCurrency: company.baseCurrency.trim(),
          timezone: company.timezone,
          accountingFramework: profile.accountingFramework,
          configurationStatus: profile.configurationStatus,
        },
        reason: 'Initialized default draft financial profile',
        correlationId: ctx.correlationId,
      });
    }

    if (!profile) {
      // Read-only uninitialized draft projection (never writes during a pure GET)
      const nowIso = new Date().toISOString();
      return {
        id: '00000000-0000-0000-0000-000000000000',
        tenantId: ctx.tenantId,
        companyId: ctx.companyId,
        baseCurrency: company.baseCurrency.trim(),
        timezone: company.timezone,
        accountingFramework: 'unconfigured',
        reportingCurrencyCode: null,
        financialYearEndMonth: null,
        financialYearEndDay: null,
        monetaryRoundingMode: 'half_up',
        fxRatePolicy: 'unconfigured',
        principalVsAgentPolicy: 'unconfigured',
        configurationStatus: 'draft',
        professionalApprovalStatus: 'unapproved',
        professionalApprovalRef: null,
        effectiveFrom: null,
        policyPayload: {},
        currentPolicyVersion: 1,
        approvedByUserId: null,
        approvedAt: null,
        firstPostingLockedAt: null,
        version: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
        policyVersions: [],
      };
    }

    return {
      id: profile.id,
      tenantId: profile.tenantId,
      companyId: profile.companyId,
      baseCurrency: company.baseCurrency.trim(),
      timezone: company.timezone,
      accountingFramework: profile.accountingFramework,
      reportingCurrencyCode: profile.reportingCurrencyCode
        ? profile.reportingCurrencyCode.trim()
        : null,
      financialYearEndMonth: profile.financialYearEndMonth,
      financialYearEndDay: profile.financialYearEndDay,
      monetaryRoundingMode: profile.monetaryRoundingMode,
      fxRatePolicy: profile.fxRatePolicy,
      principalVsAgentPolicy: profile.principalVsAgentPolicy,
      configurationStatus: profile.configurationStatus,
      professionalApprovalStatus: profile.professionalApprovalStatus,
      professionalApprovalRef: profile.professionalApprovalRef,
      effectiveFrom: profile.effectiveFrom ? toIsoDateString(profile.effectiveFrom) : null,
      policyPayload:
        profile.policyPayload &&
        typeof profile.policyPayload === 'object' &&
        !Array.isArray(profile.policyPayload)
          ? profile.policyPayload
          : {},
      currentPolicyVersion: profile.currentPolicyVersion,
      approvedByUserId: profile.approvedByUserId,
      approvedAt: profile.approvedAt ? profile.approvedAt.toISOString() : null,
      firstPostingLockedAt: profile.firstPostingLockedAt
        ? profile.firstPostingLockedAt.toISOString()
        : null,
      version: profile.version,
      createdAt: profile.createdAt.toISOString(),
      updatedAt: profile.updatedAt.toISOString(),
      policyVersions: profile.policyVersions.map((v) => this.mapPolicyVersion(v)),
    };
  }

  async getOrInitializeProfile(
    ctx: ResolvedCompanyAccountingContext,
  ): Promise<CompanyFinancialProfileDto> {
    return this.db.runInTenantTransaction(this.toScope(ctx), (tx) =>
      this.loadProfileDtoInTx(tx, ctx, false),
    );
  }

  async updateProfile(
    ctx: ResolvedCompanyAccountingContext,
    input: UpdateFinancialConfigurationRequest,
  ): Promise<CompanyFinancialProfileDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        const company = await tx.company.findFirst({
          where: { tenantId: ctx.tenantId, id: ctx.companyId },
          select: { id: true, baseCurrency: true, timezone: true },
        });
        if (!company) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'company-not-found',
            code: 'COMPANY_NOT_FOUND',
            message: 'Legal company not found.',
          });
        }

        if (input.reportingCurrencyCode) {
          const cur = await tx.currency.findFirst({
            where: { code: input.reportingCurrencyCode, status: 'active' },
            select: { code: true },
          });
          if (!cur) {
            throw new DomainRuleViolationError({
              statusCode: 422,
              slug: 'invalid-currency',
              code: 'INVALID_CURRENCY_CODE',
              message: `Currency "${input.reportingCurrencyCode}" is not an active ISO 4217 currency.`,
            });
          }
        }

        let existing = await tx.companyFinancialProfile.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
        });

        if (!existing) {
          existing = await tx.companyFinancialProfile.create({
            data: {
              tenantId: ctx.tenantId,
              companyId: ctx.companyId,
              accountingFramework: input.accountingFramework ?? 'unconfigured',
              reportingCurrencyCode: input.reportingCurrencyCode ?? null,
              financialYearEndMonth: input.financialYearEndMonth ?? null,
              financialYearEndDay: input.financialYearEndDay ?? null,
              monetaryRoundingMode: input.monetaryRoundingMode ?? 'half_up',
              fxRatePolicy: input.fxRatePolicy ?? 'unconfigured',
              principalVsAgentPolicy: input.principalVsAgentPolicy ?? 'unconfigured',
              effectiveFrom: input.effectiveFrom
                ? new Date(`${input.effectiveFrom}T00:00:00Z`)
                : null,
              policyPayload: (input.policyPayload ?? {}) as Prisma.InputJsonValue,
              configurationStatus: 'draft',
              professionalApprovalStatus: 'unapproved',
              createdByUserId: ctx.actorUserId,
              updatedByUserId: ctx.actorUserId,
            },
          });

          // Ensure company's authoritative base currency is enabled in company_currencies
          await tx.companyCurrency.upsert({
            where: {
              tenantId_companyId_currencyCode: {
                tenantId: ctx.tenantId,
                companyId: ctx.companyId,
                currencyCode: company.baseCurrency.trim(),
              },
            },
            update: { isBaseCurrency: true, isTransactionEnabled: true, status: 'active' },
            create: {
              tenantId: ctx.tenantId,
              companyId: ctx.companyId,
              currencyCode: company.baseCurrency.trim(),
              isBaseCurrency: true,
              isTransactionEnabled: true,
              isSettlementEnabled: true,
              isReportingEnabled: true,
              status: 'active',
            },
          });

          await this.auditWriter.recordInTransaction(tx, {
            tenantId: ctx.tenantId,
            companyId: ctx.companyId,
            actorUserId: ctx.actorUserId,
            actorSubject: ctx.actorSubject,
            entityType: 'company_financial_profile',
            entityId: existing.id,
            action: 'financial_profile.created',
            policyVersion: existing.currentPolicyVersion,
            newValues: {
              accountingFramework: existing.accountingFramework,
              reportingCurrencyCode: existing.reportingCurrencyCode?.trim() ?? null,
              financialYearEndMonth: existing.financialYearEndMonth,
              financialYearEndDay: existing.financialYearEndDay,
              monetaryRoundingMode: existing.monetaryRoundingMode,
              fxRatePolicy: existing.fxRatePolicy,
              principalVsAgentPolicy: existing.principalVsAgentPolicy,
            },
            reason: input.reason,
            correlationId: ctx.correlationId,
          });

          return this.loadProfileDtoInTx(tx, ctx, false);
        }

        if (input.version !== undefined && input.version !== existing.version) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'version-conflict',
            code: 'OPTIMISTIC_LOCK_CONFLICT',
            message:
              'Financial profile was modified concurrently; refresh and retry with the latest version.',
          });
        }

        if (
          existing.firstPostingLockedAt !== null &&
          ((input.accountingFramework &&
            input.accountingFramework !== existing.accountingFramework) ||
            (input.financialYearEndMonth !== undefined &&
              input.financialYearEndMonth !== existing.financialYearEndMonth))
        ) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'posting-locked-policy',
            code: 'POSTING_LOCKED_POLICY_CHANGE',
            message:
              'Accounting framework and financial year-end cannot be silently altered after financial posting begins; create a formal policy transition.',
          });
        }

        const prevValues = {
          accountingFramework: existing.accountingFramework,
          reportingCurrencyCode: existing.reportingCurrencyCode?.trim() ?? null,
          financialYearEndMonth: existing.financialYearEndMonth,
          financialYearEndDay: existing.financialYearEndDay,
          monetaryRoundingMode: existing.monetaryRoundingMode,
          fxRatePolicy: existing.fxRatePolicy,
          principalVsAgentPolicy: existing.principalVsAgentPolicy,
          configurationStatus: existing.configurationStatus,
        };

        const nextPolicyVersion =
          existing.configurationStatus === 'approved'
            ? existing.currentPolicyVersion + 1
            : existing.currentPolicyVersion;

        const updated = await tx.companyFinancialProfile.update({
          where: { id: existing.id },
          data: {
            accountingFramework: input.accountingFramework ?? existing.accountingFramework,
            reportingCurrencyCode:
              input.reportingCurrencyCode !== undefined
                ? input.reportingCurrencyCode
                : existing.reportingCurrencyCode,
            financialYearEndMonth:
              input.financialYearEndMonth !== undefined
                ? input.financialYearEndMonth
                : existing.financialYearEndMonth,
            financialYearEndDay:
              input.financialYearEndDay !== undefined
                ? input.financialYearEndDay
                : existing.financialYearEndDay,
            monetaryRoundingMode: input.monetaryRoundingMode ?? existing.monetaryRoundingMode,
            fxRatePolicy: input.fxRatePolicy ?? existing.fxRatePolicy,
            principalVsAgentPolicy: input.principalVsAgentPolicy ?? existing.principalVsAgentPolicy,
            effectiveFrom:
              input.effectiveFrom !== undefined
                ? input.effectiveFrom
                  ? new Date(`${input.effectiveFrom}T00:00:00Z`)
                  : null
                : existing.effectiveFrom,
            policyPayload:
              input.policyPayload !== undefined
                ? (input.policyPayload as Prisma.InputJsonValue)
                : ((existing.policyPayload ?? {}) as Prisma.InputJsonValue),
            // Any material edit resets approval status back to draft until re-approved
            configurationStatus: 'draft',
            professionalApprovalStatus: 'unapproved',
            professionalApprovalRef: null,
            approvedByUserId: null,
            approvedAt: null,
            currentPolicyVersion: nextPolicyVersion,
            updatedByUserId: ctx.actorUserId,
            version: { increment: 1 },
          },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'company_financial_profile',
          entityId: updated.id,
          action:
            input.accountingFramework && input.accountingFramework !== existing.accountingFramework
              ? 'accounting_framework.changed'
              : 'financial_profile.updated',
          policyVersion: updated.currentPolicyVersion,
          previousValues: prevValues,
          newValues: {
            accountingFramework: updated.accountingFramework,
            reportingCurrencyCode: updated.reportingCurrencyCode?.trim() ?? null,
            financialYearEndMonth: updated.financialYearEndMonth,
            financialYearEndDay: updated.financialYearEndDay,
            monetaryRoundingMode: updated.monetaryRoundingMode,
            fxRatePolicy: updated.fxRatePolicy,
            principalVsAgentPolicy: updated.principalVsAgentPolicy,
            configurationStatus: updated.configurationStatus,
          },
          reason: input.reason,
          correlationId: ctx.correlationId,
        });

        return this.loadProfileDtoInTx(tx, ctx, false);
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to update company financial configuration.');
    }
  }

  async submitForApproval(
    ctx: ResolvedCompanyAccountingContext,
    input: SubmitFinancialConfigurationRequest,
  ): Promise<CompanyFinancialProfileDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        // Lock financial profile row (`FOR UPDATE`) to serialize concurrent policy submissions
        await tx.$executeRaw(
          Prisma.sql`SELECT id FROM config.company_financial_profiles WHERE tenant_id = ${ctx.tenantId}::uuid AND company_id = ${ctx.companyId}::uuid FOR UPDATE`,
        );

        const company = await tx.company.findFirst({
          where: { tenantId: ctx.tenantId, id: ctx.companyId },
          select: { baseCurrency: true },
        });
        const profile = await tx.companyFinancialProfile.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
        });
        if (!company || !profile) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'financial-profile-not-found',
            code: 'FINANCIAL_PROFILE_NOT_FOUND',
            message: 'Configure the company financial profile before submitting for approval.',
          });
        }

        if (
          profile.accountingFramework === 'unconfigured' ||
          profile.fxRatePolicy === 'unconfigured' ||
          profile.principalVsAgentPolicy === 'unconfigured' ||
          profile.financialYearEndMonth === null ||
          profile.financialYearEndDay === null
        ) {
          throw new DomainRuleViolationError({
            statusCode: 422,
            slug: 'incomplete-financial-policy',
            code: 'INCOMPLETE_FINANCIAL_POLICY',
            message:
              'Mandatory accounting framework, FYE, FX rate policy, and principal-vs-agent policy must be configured before submission.',
          });
        }

        const latestVersion = await tx.accountingPolicyVersion.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
          orderBy: { policyVersion: 'desc' },
          select: { policyVersion: true },
        });
        const nextVersionNum = (latestVersion?.policyVersion ?? 0) + 1;

        const createdVersion = await tx.accountingPolicyVersion.create({
          data: {
            tenantId: ctx.tenantId,
            companyId: ctx.companyId,
            profileId: profile.id,
            policyVersion: nextVersionNum,
            status: 'pending_approval',
            effectiveFrom: new Date(`${input.effectiveFrom}T00:00:00Z`),
            accountingFramework: profile.accountingFramework,
            baseCurrencyCode: company.baseCurrency.trim(),
            reportingCurrencyCode: profile.reportingCurrencyCode,
            monetaryRoundingMode: profile.monetaryRoundingMode,
            fxRatePolicy: profile.fxRatePolicy,
            principalVsAgentPolicy: profile.principalVsAgentPolicy,
            policyPayload: profile.policyPayload ?? {},
            changeReason: input.changeReason,
            createdByUserId: ctx.actorUserId,
          },
        });

        await tx.companyFinancialProfile.update({
          where: { id: profile.id },
          data: {
            configurationStatus: 'pending_approval',
            currentPolicyVersion: nextVersionNum,
            effectiveFrom: new Date(`${input.effectiveFrom}T00:00:00Z`),
            updatedByUserId: ctx.actorUserId,
            version: { increment: 1 },
          },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'accounting_policy_version',
          entityId: createdVersion.id,
          action: 'financial_configuration.submitted',
          policyVersion: nextVersionNum,
          newValues: {
            policyVersion: nextVersionNum,
            effectiveFrom: input.effectiveFrom,
            accountingFramework: profile.accountingFramework,
            status: 'pending_approval',
          },
          reason: input.changeReason,
          correlationId: ctx.correlationId,
        });

        return this.loadProfileDtoInTx(tx, ctx, false);
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to submit financial configuration for approval.');
    }
  }

  async approveConfiguration(
    ctx: ResolvedCompanyAccountingContext,
    input: ApproveFinancialConfigurationRequest,
  ): Promise<CompanyFinancialProfileDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        // Lock profile row (`FOR UPDATE`) to serialize concurrent approvals & prevent dual-approved versions
        await tx.$executeRaw(
          Prisma.sql`SELECT id FROM config.company_financial_profiles WHERE tenant_id = ${ctx.tenantId}::uuid AND company_id = ${ctx.companyId}::uuid FOR UPDATE`,
        );

        const profile = await tx.companyFinancialProfile.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
        });
        if (!profile) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'financial-profile-not-found',
            code: 'FINANCIAL_PROFILE_NOT_FOUND',
            message: 'Company financial profile not found.',
          });
        }

        const pendingVersion = input.policyVersionId
          ? await tx.accountingPolicyVersion.findFirst({
              where: {
                tenantId: ctx.tenantId,
                companyId: ctx.companyId,
                id: input.policyVersionId,
                status: 'pending_approval',
              },
            })
          : await tx.accountingPolicyVersion.findFirst({
              where: {
                tenantId: ctx.tenantId,
                companyId: ctx.companyId,
                status: 'pending_approval',
              },
              orderBy: { policyVersion: 'desc' },
            });

        if (!pendingVersion) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'no-pending-policy-version',
            code: 'NO_PENDING_POLICY_VERSION',
            message:
              'No pending accounting policy version exists to approve. Submit a policy version first.',
          });
        }

        // Strict Maker != Checker Segregation of Duties + MFA AAL2 enforcement
        const sodDecision = evaluateFinancialConfigApprovalPolicy({
          makerUserId: pendingVersion.createdByUserId,
          approverUserId: ctx.actorUserId,
          mfaVerified: ctx.mfaLevel === 'aal2',
          operation: 'financial_configuration_approval',
        });
        if (!sodDecision.allowed) {
          throw new DomainRuleViolationError({
            statusCode: 403,
            slug: 'sod-violation',
            code: sodDecision.code ?? 'SOD_SELF_APPROVAL_PROHIBITED',
            message:
              sodDecision.reason ??
              'Policy preparer cannot independently approve their own financial configuration.',
          });
        }

        // Supersede any previously approved policy version with strictly non-overlapping effective dates
        const priorApproved = await tx.accountingPolicyVersion.findMany({
          where: {
            tenantId: ctx.tenantId,
            companyId: ctx.companyId,
            status: 'approved',
          },
        });
        for (const prev of priorApproved) {
          const prevStartIso = toIsoDateString(prev.effectiveFrom);
          const nextStartIso = toIsoDateString(pendingVersion.effectiveFrom);
          if (nextStartIso <= prevStartIso) {
            throw new DomainRuleViolationError({
              statusCode: 422,
              slug: 'policy-effective-date-overlap',
              code: 'POLICY_EFFECTIVE_DATE_MUST_ADVANCE',
              message: `Superseding policy version effectiveFrom (${nextStartIso}) must be strictly later than currently approved version effectiveFrom (${prevStartIso}).`,
            });
          }
          const supersededEndDate = new Date(pendingVersion.effectiveFrom.getTime() - 86_400_000);
          await tx.accountingPolicyVersion.update({
            where: { id: prev.id },
            data: {
              status: 'superseded',
              effectiveTo: supersededEndDate,
            },
          });
        }

        const now = new Date();
        await tx.accountingPolicyVersion.update({
          where: { id: pendingVersion.id },
          data: {
            status: 'approved',
            approvedByUserId: ctx.actorUserId,
            approvedAt: now,
            professionalApprovalRef: input.professionalApprovalRef ?? null,
          },
        });

        await tx.companyFinancialProfile.update({
          where: { id: profile.id },
          data: {
            configurationStatus: 'approved',
            professionalApprovalStatus: input.professionalApprovalStatus,
            professionalApprovalRef: input.professionalApprovalRef ?? null,
            approvedByUserId: ctx.actorUserId,
            approvedAt: now,
            currentPolicyVersion: pendingVersion.policyVersion,
            updatedByUserId: ctx.actorUserId,
            version: { increment: 1 },
          },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'accounting_policy_version',
          entityId: pendingVersion.id,
          action: 'financial_configuration.approved',
          policyVersion: pendingVersion.policyVersion,
          previousValues: { status: 'pending_approval' },
          newValues: {
            status: 'approved',
            approvedByUserId: ctx.actorUserId,
            professionalApprovalStatus: input.professionalApprovalStatus,
            professionalApprovalRef: input.professionalApprovalRef ?? null,
          },
          reason: input.reason,
          correlationId: ctx.correlationId,
        });

        return this.loadProfileDtoInTx(tx, ctx, false);
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to approve financial configuration.');
    }
  }

  async evaluateReadiness(
    ctx: ResolvedCompanyAccountingContext,
  ): Promise<FinancialConfigurationReadinessDto> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const company = await tx.company.findFirst({
        where: { tenantId: ctx.tenantId, id: ctx.companyId },
        select: { baseCurrency: true, status: true },
      });
      if (!company) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'company-not-found',
          code: 'COMPANY_NOT_FOUND',
          message: 'Legal company not found.',
        });
      }

      const [
        profile,
        baseCurrencyRow,
        openYears,
        openPeriods,
        activePostingAccounts,
        controlMappings,
        postingMappings,
      ] = await Promise.all([
        tx.companyFinancialProfile.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
        }),
        tx.companyCurrency.findFirst({
          where: {
            tenantId: ctx.tenantId,
            companyId: ctx.companyId,
            currencyCode: company.baseCurrency.trim(),
            isBaseCurrency: true,
            status: 'active',
          },
        }),
        tx.financialYear.count({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId, status: 'open' },
        }),
        tx.accountingPeriod.count({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId, status: 'open' },
        }),
        tx.account.count({
          where: {
            tenantId: ctx.tenantId,
            companyId: ctx.companyId,
            status: 'active',
            isPostingAccount: true,
          },
        }),
        tx.controlAccountMapping.findMany({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId, status: 'active' },
          select: { purpose: true },
        }),
        tx.postingAccountMapping.count({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId, status: 'active' },
        }),
      ]);

      const checks: ReadinessCheckItemDto[] = [];

      const hasMandatoryPolicies = Boolean(
        profile &&
        profile.accountingFramework !== 'unconfigured' &&
        profile.fxRatePolicy !== 'unconfigured' &&
        profile.principalVsAgentPolicy !== 'unconfigured' &&
        profile.financialYearEndMonth !== null &&
        profile.financialYearEndDay !== null,
      );
      checks.push({
        code: 'MANDATORY_FINANCIAL_POLICIES',
        category: 'policy',
        severity: 'blocking',
        passed: hasMandatoryPolicies,
        message: hasMandatoryPolicies
          ? 'Accounting framework, financial year-end, FX policy, and principal-vs-agent policy are configured.'
          : 'Missing mandatory financial policies (framework, financial year-end, FX policy, or principal-vs-agent policy).',
      });

      const isPolicyApproved = profile?.configurationStatus === 'approved';
      checks.push({
        code: 'INTERNAL_POLICY_APPROVAL',
        category: 'policy',
        severity: 'blocking',
        passed: isPolicyApproved,
        message: isPolicyApproved
          ? 'Internal financial configuration policy version has been independently approved.'
          : 'Company financial configuration has not yet been submitted and independently approved.',
      });

      const isProfessionallyApproved = profile?.professionalApprovalStatus === 'approved';
      checks.push({
        code: 'PROFESSIONAL_ACCOUNTANT_APPROVAL',
        category: 'professional_approval',
        severity: 'blocking',
        passed: isProfessionallyApproved,
        message: isProfessionallyApproved
          ? `Qualified Malaysian accountant approval recorded (${profile.professionalApprovalRef ?? 'reference on file'}).`
          : 'Qualified Malaysian Chartered Accountant sign-off has NOT been recorded (technical setup is distinct from professional approval).',
      });

      const hasBaseCurrency = Boolean(baseCurrencyRow);
      checks.push({
        code: 'BASE_CURRENCY_ENABLED',
        category: 'currency',
        severity: 'blocking',
        passed: hasBaseCurrency,
        message: hasBaseCurrency
          ? `Base currency (${company.baseCurrency.trim()}) is enabled in company currency configuration.`
          : `Company base currency (${company.baseCurrency.trim()}) is not yet enabled in config.company_currencies.`,
      });

      const hasCalendar = openYears > 0 && openPeriods > 0;
      checks.push({
        code: 'OPEN_FISCAL_CALENDAR',
        category: 'calendar',
        severity: 'blocking',
        passed: hasCalendar,
        message: hasCalendar
          ? `${String(openYears)} open financial year(s) and ${String(openPeriods)} open accounting period(s) configured.`
          : 'At least one open financial year and one open accounting period are required before posting.',
      });

      const hasActiveCoa = activePostingAccounts > 0;
      checks.push({
        code: 'ACTIVE_CHART_OF_ACCOUNTS',
        category: 'coa',
        severity: 'blocking',
        passed: hasActiveCoa,
        message: hasActiveCoa
          ? `${String(activePostingAccounts)} active posting accounts exist in the Chart of Accounts.`
          : 'Chart of Accounts has no active posting accounts configured.',
      });

      const configuredPurposes = new Set(controlMappings.map((m) => m.purpose));
      const missingControls = REQUIRED_TRAVEL_CONTROL_PURPOSES.filter(
        (p) => !configuredPurposes.has(p),
      );
      checks.push({
        code: 'REQUIRED_CONTROL_ACCOUNTS',
        category: 'control_accounts',
        severity: 'blocking',
        passed: missingControls.length === 0,
        message:
          missingControls.length === 0
            ? 'All mandatory travel agency control accounts are mapped to active posting accounts.'
            : `Missing mandatory control-account mappings: ${missingControls.join(', ')}.`,
      });

      const hasPostingMappings = postingMappings > 0;
      checks.push({
        code: 'POSTING_MAPPINGS_CONFIGURED',
        category: 'posting_mappings',
        severity: 'warning',
        passed: hasPostingMappings,
        message: hasPostingMappings
          ? `${String(postingMappings)} active posting-account mapping(s) registered for Phase 05+ modules.`
          : 'No posting-account event mappings configured yet (required before activating automated Phase 05+ postings).',
      });

      const blockingIssues = checks
        .filter((c) => c.severity === 'blocking' && !c.passed)
        .map((c) => `${c.code}: ${c.message}`);
      const warnings = checks
        .filter((c) => c.severity === 'warning' && !c.passed)
        .map((c) => `${c.code}: ${c.message}`);

      const technicallyConfigured = checks
        .filter((c) => c.severity === 'blocking' && c.code !== 'PROFESSIONAL_ACCOUNTANT_APPROVAL')
        .every((c) => c.passed);

      return {
        companyId: ctx.companyId,
        technicallyConfigured,
        professionallyApproved: isProfessionallyApproved,
        readyForFuturePosting: technicallyConfigured && isProfessionallyApproved,
        checks,
        blockingIssues,
        warnings,
      };
    });
  }

  async listAuditEvents(
    ctx: ResolvedCompanyAccountingContext,
    query: FinancialConfigAuditQuery,
  ): Promise<OffsetPaginatedResult<FinancialConfigAuditEventDto>> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const where: Prisma.FinancialConfigurationEventWhereInput = {
        tenantId: ctx.tenantId,
        companyId: ctx.companyId,
        ...(query.entityType ? { entityType: query.entityType } : {}),
        ...(query.action ? { action: query.action } : {}),
      };
      const [total, rows] = await Promise.all([
        tx.financialConfigurationEvent.count({ where }),
        tx.financialConfigurationEvent.findMany({
          where,
          orderBy: { occurredAt: 'desc' },
          skip: (query.page - 1) * query.limit,
          take: query.limit,
        }),
      ]);

      return {
        items: rows.map((r) => ({
          id: r.id,
          tenantId: r.tenantId,
          companyId: r.companyId,
          actorUserId: r.actorUserId,
          entityType: r.entityType,
          entityId: r.entityId,
          action: r.action,
          policyVersion: r.policyVersion,
          previousValues:
            r.previousValues &&
            typeof r.previousValues === 'object' &&
            !Array.isArray(r.previousValues)
              ? r.previousValues
              : null,
          newValues:
            r.newValues && typeof r.newValues === 'object' && !Array.isArray(r.newValues)
              ? r.newValues
              : null,
          reason: r.reason,
          correlationId: r.correlationId,
          occurredAt: r.occurredAt.toISOString(),
        })),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit)),
        },
      };
    });
  }
}
