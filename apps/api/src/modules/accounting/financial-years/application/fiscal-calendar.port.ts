import type {
  AccountingPeriodDto,
  CreateFinancialYearRequest,
  UpdateFinancialYearRequest,
  FinancialYearDto,
  GenerateAccountingPeriodsRequest,
  TransitionAccountingPeriodStatusRequest,
  TransitionFinancialYearStatusRequest,
} from '@erp/contracts';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export const FISCAL_CALENDAR_REPOSITORY = Symbol('FISCAL_CALENDAR_REPOSITORY');

export interface FiscalCalendarRepositoryPort {
  listFinancialYears(ctx: ResolvedCompanyAccountingContext): Promise<readonly FinancialYearDto[]>;
  createFinancialYear(
    ctx: ResolvedCompanyAccountingContext,
    input: CreateFinancialYearRequest,
  ): Promise<FinancialYearDto>;
  updateFinancialYear(
    ctx: ResolvedCompanyAccountingContext,
    financialYearId: string,
    input: UpdateFinancialYearRequest,
  ): Promise<FinancialYearDto>;
  transitionFinancialYearStatus(
    ctx: ResolvedCompanyAccountingContext,
    financialYearId: string,
    input: TransitionFinancialYearStatusRequest,
  ): Promise<FinancialYearDto>;
  listPeriodsForYear(
    ctx: ResolvedCompanyAccountingContext,
    financialYearId: string,
  ): Promise<readonly AccountingPeriodDto[]>;
  generatePeriodsForYear(
    ctx: ResolvedCompanyAccountingContext,
    financialYearId: string,
    input: GenerateAccountingPeriodsRequest,
  ): Promise<{ readonly generated: boolean; readonly items: readonly AccountingPeriodDto[] }>;
  transitionPeriodStatus(
    ctx: ResolvedCompanyAccountingContext,
    periodId: string,
    input: TransitionAccountingPeriodStatusRequest,
    effectivePermissions: ReadonlySet<string>,
  ): Promise<AccountingPeriodDto>;
}
