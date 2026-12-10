import { Inject, Injectable } from '@nestjs/common';
import type {
  CreateFinancialYearRequest,
  UpdateFinancialYearRequest,
  FinancialYearDto,
  TransitionFinancialYearStatusRequest,
} from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { assertCompanyAccountingAccess } from '../../shared/application/company-scope.guard';
import {
  FISCAL_CALENDAR_REPOSITORY,
  type FiscalCalendarRepositoryPort,
} from './fiscal-calendar.port';

@Injectable()
export class FinancialYearsService {
  constructor(
    @Inject(FISCAL_CALENDAR_REPOSITORY)
    private readonly repo: FiscalCalendarRepositoryPort,
  ) {}

  async list(ctx: AuthenticatedRequestContext): Promise<{ items: readonly FinancialYearDto[] }> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.financial_year.read',
      allowBranchRead: true,
    });
    const items = await this.repo.listFinancialYears(scope);
    return { items };
  }

  async create(
    ctx: AuthenticatedRequestContext,
    input: CreateFinancialYearRequest,
  ): Promise<FinancialYearDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.financial_year.manage',
      requireMfa: ctx.mfaLevel === 'unknown',
    });
    return this.repo.createFinancialYear(scope, input);
  }

  async update(
    ctx: AuthenticatedRequestContext,
    financialYearId: string,
    input: UpdateFinancialYearRequest,
  ): Promise<FinancialYearDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.financial_year.manage',
      requireMfa: ctx.mfaLevel === 'unknown',
    });
    return this.repo.updateFinancialYear(scope, financialYearId, input);
  }

  async transitionStatus(
    ctx: AuthenticatedRequestContext,
    financialYearId: string,
    input: TransitionFinancialYearStatusRequest,
  ): Promise<FinancialYearDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.financial_year.manage',
      requireMfa: true,
    });
    return this.repo.transitionFinancialYearStatus(scope, financialYearId, input);
  }
}
