import { Injectable } from '@nestjs/common';
import type {
  AccountingPeriodDto,
  CreateFinancialYearRequest,
  UpdateFinancialYearRequest,
  FinancialYearDto,
  GenerateAccountingPeriodsRequest,
  TransitionAccountingPeriodStatusRequest,
  TransitionFinancialYearStatusRequest,
} from '@erp/contracts';
import { Prisma } from '@erp/database';
import { evaluatePeriodReopenIndependencePolicy } from '@erp/permissions';
import { DomainRuleViolationError } from '../../../../common/errors/domain.exception';
import { DatabaseLifecycleService } from '../../../../core/database/database-lifecycle.service';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';
import {
  generateMonthlyAccountingPeriods,
  toIsoDateString,
  validateAccountingPeriodTransition,
  validateFinancialYearTransition,
} from '../../shared/domain/accounting-policies';
import { lockCompanyAccounting } from '../../shared/infrastructure/company-accounting-lock';
import {
  FinancialConfigAuditWriter,
  rethrowAccountingDbError,
} from '../../shared/infrastructure/financial-config-audit.writer';
import type { FiscalCalendarRepositoryPort } from '../application/fiscal-calendar.port';

const calendarLinks = { _count: { select: { periods: true } } } as const;

function calendarEditable(year: { status: string; _count: { periods: number } }) {
  return year.status === 'draft' && year._count.periods === 0;
}

@Injectable()
export class PrismaFiscalCalendarRepository implements FiscalCalendarRepositoryPort {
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

  private mapFy(fy: {
    id: string;
    tenantId: string;
    companyId: string;
    code: string;
    name: string;
    startDate: Date;
    endDate: Date;
    status: 'draft' | 'open' | 'closing_pending' | 'closed';
    isInitialTransitionYear: boolean;
    notes: string | null;
    version: number;
    createdAt: Date;
    updatedAt: Date;
  }): FinancialYearDto {
    return {
      id: fy.id,
      tenantId: fy.tenantId,
      companyId: fy.companyId,
      code: fy.code,
      name: fy.name,
      startDate: toIsoDateString(fy.startDate),
      endDate: toIsoDateString(fy.endDate),
      status: fy.status,
      isInitialTransitionYear: fy.isInitialTransitionYear,
      notes: fy.notes,
      version: fy.version,
      createdAt: fy.createdAt.toISOString(),
      updatedAt: fy.updatedAt.toISOString(),
    };
  }

  private mapPeriod(p: {
    id: string;
    tenantId: string;
    companyId: string;
    financialYearId: string;
    periodNumber: number;
    code: string;
    name: string;
    periodType: 'ordinary' | 'adjustment';
    startDate: Date;
    endDate: Date;
    status: 'draft' | 'open' | 'soft_locked' | 'hard_locked' | 'closed';
    lockedByUserId: string | null;
    lockedAt: Date | null;
    version: number;
    createdAt: Date;
    updatedAt: Date;
  }): AccountingPeriodDto {
    return {
      id: p.id,
      tenantId: p.tenantId,
      companyId: p.companyId,
      financialYearId: p.financialYearId,
      periodNumber: p.periodNumber,
      code: p.code,
      name: p.name,
      periodType: p.periodType,
      startDate: toIsoDateString(p.startDate),
      endDate: toIsoDateString(p.endDate),
      status: p.status,
      lockedByUserId: p.lockedByUserId,
      lockedAt: p.lockedAt ? p.lockedAt.toISOString() : null,
      version: p.version,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    };
  }

  private async chequeLinkedYears(tx: Prisma.TransactionClient) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT financial_year_id AS id FROM accounting.financial_years_with_cheques()
    `;
    return new Set(rows.map((row) => row.id));
  }

  async listFinancialYears(
    ctx: ResolvedCompanyAccountingContext,
  ): Promise<readonly FinancialYearDto[]> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const rows = await tx.financialYear.findMany({
        where: { tenantId: ctx.tenantId, companyId: ctx.companyId },
        orderBy: { startDate: 'desc' },
        include: calendarLinks,
      });
      const linkedYears = await this.chequeLinkedYears(tx);
      return rows.map((row) => ({
        ...this.mapFy(row),
        calendarEditable: calendarEditable(row) && !linkedYears.has(row.id),
      }));
    });
  }

  async createFinancialYear(
    ctx: ResolvedCompanyAccountingContext,
    input: CreateFinancialYearRequest,
  ): Promise<FinancialYearDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        await lockCompanyAccounting(tx, ctx, 'accounting_calendar');
        let code = input.code;
        if (!code) {
          const from = input.startDate.slice(0, 4);
          const to = input.endDate.slice(0, 4);
          const baseCode = from === to ? from : from + '-' + to;
          const existing = await tx.financialYear.findMany({
            where: {
              tenantId: ctx.tenantId,
              companyId: ctx.companyId,
              code: { startsWith: baseCode },
            },
            select: { code: true },
          });
          const usedCodes = new Set(existing.map((year) => year.code));
          code = baseCode;
          for (let suffix = 2; usedCodes.has(code); suffix++)
            code = baseCode + '-' + String(suffix);
        }
        const created = await tx.financialYear.create({
          data: {
            tenantId: ctx.tenantId,
            companyId: ctx.companyId,
            code,
            name: input.name,
            startDate: new Date(`${input.startDate}T00:00:00Z`),
            endDate: new Date(`${input.endDate}T00:00:00Z`),
            status: 'draft',
            isInitialTransitionYear: input.isInitialTransitionYear,
            notes: input.notes ?? null,
          },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'financial_year',
          entityId: created.id,
          action: 'financial_year.created',
          newValues: {
            code: created.code,
            startDate: input.startDate,
            endDate: input.endDate,
            status: created.status,
            isInitialTransitionYear: created.isInitialTransitionYear,
          },
          reason: input.notes ?? 'Created financial year',
          correlationId: ctx.correlationId,
        });

        return { ...this.mapFy(created), calendarEditable: true };
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to create financial year.');
    }
  }

  async updateFinancialYear(
    ctx: ResolvedCompanyAccountingContext,
    financialYearId: string,
    input: UpdateFinancialYearRequest,
  ): Promise<FinancialYearDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        await lockCompanyAccounting(tx, ctx, 'accounting_calendar');
        const existing = await tx.financialYear.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId, id: financialYearId },
          include: calendarLinks,
        });
        if (!existing) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'financial-year-not-found',
            code: 'FINANCIAL_YEAR_NOT_FOUND',
            message: 'Financial year not found within this legal company.',
          });
        }
        if (existing.version !== input.version) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'version-conflict',
            code: 'OPTIMISTIC_LOCK_CONFLICT',
            message: 'Financial year was modified concurrently. Refresh the list before saving.',
          });
        }
        const editable =
          calendarEditable(existing) && !(await this.chequeLinkedYears(tx)).has(existing.id);
        if (input.calendar && !editable) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'financial-year-calendar-locked',
            code: 'FINANCIAL_YEAR_CALENDAR_LOCKED',
            message:
              'Edit the code and dates only on a draft fiscal year with no periods or linked cheques.',
          });
        }

        const updated = await tx.financialYear.update({
          where: { id: existing.id },
          data: {
            name: input.name,
            notes:
              input.notes === undefined ? existing.notes : input.notes === '' ? null : input.notes,
            ...(input.calendar && {
              code: input.calendar.code,
              startDate: new Date(`${input.calendar.startDate}T00:00:00Z`),
              endDate: new Date(`${input.calendar.endDate}T00:00:00Z`),
              isInitialTransitionYear: input.calendar.isInitialTransitionYear,
            }),
            version: { increment: 1 },
          },
        });
        const snapshot = (row: typeof updated) => ({
          code: row.code,
          name: row.name,
          notes: row.notes,
          startDate: toIsoDateString(row.startDate),
          endDate: toIsoDateString(row.endDate),
          isInitialTransitionYear: row.isInitialTransitionYear,
          version: row.version,
        });
        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'financial_year',
          entityId: existing.id,
          action: 'financial_year.updated',
          previousValues: snapshot(existing),
          newValues: snapshot(updated),
          reason: 'Updated fiscal year details',
          correlationId: ctx.correlationId,
        });
        return { ...this.mapFy(updated), calendarEditable: editable };
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to update financial year details.');
    }
  }

  async transitionFinancialYearStatus(
    ctx: ResolvedCompanyAccountingContext,
    financialYearId: string,
    input: TransitionFinancialYearStatusRequest,
  ): Promise<FinancialYearDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        await lockCompanyAccounting(tx, ctx, 'accounting_calendar');
        const existing = await tx.financialYear.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId, id: financialYearId },
        });
        if (!existing) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'financial-year-not-found',
            code: 'FINANCIAL_YEAR_NOT_FOUND',
            message: 'Financial year not found within this legal company.',
          });
        }
        if (existing.version !== input.version) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'version-conflict',
            code: 'OPTIMISTIC_LOCK_CONFLICT',
            message: 'Financial year was modified concurrently; refresh and retry.',
          });
        }

        const check = validateFinancialYearTransition(existing.status, input.status);
        if (!check.valid) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'invalid-financial-year-transition',
            code: check.code ?? 'INVALID_FINANCIAL_YEAR_TRANSITION',
            message: check.message ?? 'Invalid financial year status transition.',
          });
        }

        const updated = await tx.financialYear.update({
          where: { id: existing.id },
          data: { status: input.status, version: { increment: 1 } },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'financial_year',
          entityId: updated.id,
          action: 'financial_year.status_changed',
          previousValues: { status: existing.status, version: existing.version },
          newValues: { status: updated.status, version: updated.version },
          reason: input.reason,
          correlationId: ctx.correlationId,
        });

        return this.mapFy(updated);
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to update financial year status.');
    }
  }

  async listPeriodsForYear(
    ctx: ResolvedCompanyAccountingContext,
    financialYearId: string,
  ): Promise<readonly AccountingPeriodDto[]> {
    return this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
      const fy = await tx.financialYear.findFirst({
        where: { tenantId: ctx.tenantId, companyId: ctx.companyId, id: financialYearId },
        select: { id: true },
      });
      if (!fy) {
        throw new DomainRuleViolationError({
          statusCode: 404,
          slug: 'financial-year-not-found',
          code: 'FINANCIAL_YEAR_NOT_FOUND',
          message: 'Financial year not found within this legal company.',
        });
      }
      const rows = await tx.accountingPeriod.findMany({
        where: {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          financialYearId,
        },
        orderBy: { periodNumber: 'asc' },
      });
      return rows.map((r) => this.mapPeriod(r));
    });
  }

  async generatePeriodsForYear(
    ctx: ResolvedCompanyAccountingContext,
    financialYearId: string,
    input: GenerateAccountingPeriodsRequest,
  ): Promise<{ readonly generated: boolean; readonly items: readonly AccountingPeriodDto[] }> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        await lockCompanyAccounting(tx, ctx, 'accounting_calendar');
        // Lock the parent after acquiring the calendar lock.
        await tx.$executeRaw(
          Prisma.sql`SELECT id FROM accounting.financial_years WHERE tenant_id = ${ctx.tenantId}::uuid AND company_id = ${ctx.companyId}::uuid AND id = ${financialYearId}::uuid FOR UPDATE`,
        );

        const fy = await tx.financialYear.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId, id: financialYearId },
        });
        if (!fy) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'financial-year-not-found',
            code: 'FINANCIAL_YEAR_NOT_FOUND',
            message: 'Financial year not found within this legal company.',
          });
        }

        const ordinaryDraft =
          input.initialStatus === 'draft' &&
          !input.includeAdjustmentPeriod &&
          !fy.isInitialTransitionYear;
        const [assurance] = await tx.$queryRaw<{ allowed: boolean }[]>(
          Prisma.sql`SELECT platform.workspace_assurance_satisfied(${ctx.mfaLevel}, ${ordinaryDraft}) AS allowed`,
        );
        if (!assurance?.allowed)
          throw new DomainRuleViolationError({
            code: 'MFA_ASSURANCE_REQUIRED',
            statusCode: 403,
            slug: 'mfa-assurance-required',
            message: 'Verify your authenticator to generate these periods.',
          });

        const existingPeriods = await tx.accountingPeriod.findMany({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId, financialYearId },
          orderBy: { periodNumber: 'asc' },
        });
        if (existingPeriods.length > 0) {
          return {
            generated: false,
            items: existingPeriods.map((p) => this.mapPeriod(p)),
          };
        }

        const slices = generateMonthlyAccountingPeriods({
          fyCode: fy.code,
          startDate: toIsoDateString(fy.startDate),
          endDate: toIsoDateString(fy.endDate),
          includeAdjustmentPeriod: input.includeAdjustmentPeriod,
        });

        const created: AccountingPeriodDto[] = [];
        for (const slice of slices) {
          const row = await tx.accountingPeriod.create({
            data: {
              tenantId: ctx.tenantId,
              companyId: ctx.companyId,
              financialYearId: fy.id,
              periodNumber: slice.periodNumber,
              code: slice.code,
              name: slice.name,
              periodType: slice.periodType,
              startDate: new Date(`${slice.startDate}T00:00:00Z`),
              endDate: new Date(`${slice.endDate}T00:00:00Z`),
              status: input.initialStatus,
            },
          });
          created.push(this.mapPeriod(row));
        }

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'accounting_period',
          entityId: fy.id,
          action: 'accounting_periods.generated',
          newValues: {
            financialYearCode: fy.code,
            count: created.length,
            initialStatus: input.initialStatus,
            includeAdjustmentPeriod: input.includeAdjustmentPeriod,
          },
          reason: `Generated ${String(created.length)} accounting periods for ${fy.code}`,
          correlationId: ctx.correlationId,
        });

        return { generated: true, items: created };
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to generate accounting periods.');
    }
  }

  async transitionPeriodStatus(
    ctx: ResolvedCompanyAccountingContext,
    periodId: string,
    input: TransitionAccountingPeriodStatusRequest,
    effectivePermissions: ReadonlySet<string>,
  ): Promise<AccountingPeriodDto> {
    try {
      return await this.db.runInTenantTransaction(this.toScope(ctx), async (tx) => {
        await lockCompanyAccounting(tx, ctx, 'accounting_calendar');
        // Take the period row lock after obtaining exclusive access to the calendar.
        await tx.$executeRaw(
          Prisma.sql`SELECT id FROM accounting.accounting_periods WHERE tenant_id = ${ctx.tenantId}::uuid AND company_id = ${ctx.companyId}::uuid AND id = ${periodId}::uuid FOR UPDATE`,
        );

        const existing = await tx.accountingPeriod.findFirst({
          where: { tenantId: ctx.tenantId, companyId: ctx.companyId, id: periodId },
        });
        if (!existing) {
          throw new DomainRuleViolationError({
            statusCode: 404,
            slug: 'accounting-period-not-found',
            code: 'ACCOUNTING_PERIOD_NOT_FOUND',
            message: 'Accounting period not found within this legal company.',
          });
        }
        if (existing.version !== input.version) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'version-conflict',
            code: 'OPTIMISTIC_LOCK_CONFLICT',
            message: 'Accounting period was modified concurrently; refresh and retry.',
          });
        }

        const transition = validateAccountingPeriodTransition(existing.status, input.status);
        if (!transition.valid) {
          throw new DomainRuleViolationError({
            statusCode: 409,
            slug: 'invalid-period-transition',
            code: transition.code ?? 'INVALID_ACCOUNTING_PERIOD_TRANSITION',
            message: transition.message ?? 'Invalid accounting period status transition.',
          });
        }

        if (
          transition.requiredPermission &&
          !effectivePermissions.has(transition.requiredPermission)
        ) {
          throw new DomainRuleViolationError({
            statusCode: 403,
            slug: 'insufficient-permissions',
            code: 'INSUFFICIENT_PERMISSIONS',
            message: `Missing required permission "${transition.requiredPermission}" for this period transition.`,
          });
        }

        if (transition.isReopen) {
          const reopenDecision = evaluatePeriodReopenIndependencePolicy({
            requesterUserId: ctx.actorUserId,
            approverUserId: input.approverUserId ?? null,
            auditReason: input.reason,
            mfaVerified: ctx.mfaLevel === 'aal2',
            passwordAssuranceAllowed:
              ctx.mfaLevel === 'aal1' && ctx.workspaceAuthenticator?.mode === 'off',
          });
          if (!reopenDecision.allowed) {
            throw new DomainRuleViolationError({
              statusCode: 403,
              slug: 'period-reopen-sod-denied',
              code: reopenDecision.code ?? 'SOD_PERIOD_REOPEN_INDEPENDENCE',
              message:
                reopenDecision.reason ??
                'Reopening a locked accounting period requires MFA, audit justification, and independent approver.',
            });
          }
          if (input.approverUserId) {
            const approverMember = await tx.tenantMembership.findFirst({
              where: {
                tenantId: ctx.tenantId,
                userId: input.approverUserId,
                status: 'active',
              },
              select: { id: true },
            });
            if (!approverMember) {
              throw new DomainRuleViolationError({
                statusCode: 422,
                slug: 'invalid-period-reopen-approver',
                code: 'INVALID_APPROVER_USER',
                message:
                  'The specified independent approver is not an active member of this tenant.',
              });
            }
          }
        }

        const isLocking = input.status === 'soft_locked' || input.status === 'hard_locked';
        const updated = await tx.accountingPeriod.update({
          where: { id: existing.id },
          data: {
            status: input.status,
            lockedByUserId: isLocking ? ctx.actorUserId : null,
            lockedAt: isLocking ? new Date() : null,
            version: { increment: 1 },
          },
        });

        await this.auditWriter.recordInTransaction(tx, {
          tenantId: ctx.tenantId,
          companyId: ctx.companyId,
          actorUserId: ctx.actorUserId,
          actorSubject: ctx.actorSubject,
          entityType: 'accounting_period',
          entityId: updated.id,
          action: transition.isReopen
            ? 'accounting_period.reopened'
            : isLocking
              ? 'accounting_period.locked'
              : 'accounting_period.status_changed',
          previousValues: { status: existing.status, version: existing.version },
          newValues: {
            status: updated.status,
            version: updated.version,
            approverUserId: input.approverUserId ?? null,
          },
          reason: input.reason,
          correlationId: ctx.correlationId,
        });

        return this.mapPeriod(updated);
      });
    } catch (err) {
      rethrowAccountingDbError(err, 'Unable to update accounting period status.');
    }
  }
}
