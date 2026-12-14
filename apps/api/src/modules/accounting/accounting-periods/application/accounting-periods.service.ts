import { Inject, Injectable } from '@nestjs/common';
import type {
  AccountingPeriodDto,
  GenerateAccountingPeriodsRequest,
  TransitionAccountingPeriodStatusRequest,
} from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { assertCompanyAccountingAccess } from '../../shared/application/company-scope.guard';
import {
  FISCAL_CALENDAR_REPOSITORY,
  type FiscalCalendarRepositoryPort,
} from '../../financial-years/application/fiscal-calendar.port';

@Injectable()
export class AccountingPeriodsService {
  constructor(
    @Inject(FISCAL_CALENDAR_REPOSITORY)
    private readonly repo: FiscalCalendarRepositoryPort,
  ) {}

  async listForYear(
    ctx: AuthenticatedRequestContext,
    financialYearId: string,
  ): Promise<{ items: readonly AccountingPeriodDto[] }> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.period.read',
      allowBranchRead: true,
    });
    const items = await this.repo.listPeriodsForYear(scope, financialYearId);
    return { items };
  }

  async generateForYear(
    ctx: AuthenticatedRequestContext,
    financialYearId: string,
    input: GenerateAccountingPeriodsRequest,
  ): Promise<{ readonly generated: boolean; readonly items: readonly AccountingPeriodDto[] }> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.period.manage',
      requireMfa: true,
      ordinaryDraft: input.initialStatus === 'draft' && !input.includeAdjustmentPeriod,
    });
    return this.repo.generatePeriodsForYear(scope, financialYearId, input);
  }

  async transitionStatus(
    ctx: AuthenticatedRequestContext,
    periodId: string,
    input: TransitionAccountingPeriodStatusRequest,
  ): Promise<AccountingPeriodDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.period.manage',
      requireMfa: true,
    });
    return this.repo.transitionPeriodStatus(scope, periodId, input, ctx.effectivePermissions);
  }
}
