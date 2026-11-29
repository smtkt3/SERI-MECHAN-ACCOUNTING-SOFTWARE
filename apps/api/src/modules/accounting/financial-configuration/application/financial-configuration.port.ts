import type {
  ApproveFinancialConfigurationRequest,
  CompanyFinancialProfileDto,
  FinancialConfigAuditEventDto,
  FinancialConfigAuditQuery,
  FinancialConfigurationReadinessDto,
  OffsetPaginatedResult,
  SubmitFinancialConfigurationRequest,
  UpdateFinancialConfigurationRequest,
} from '@erp/contracts';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export const FINANCIAL_CONFIGURATION_REPOSITORY = Symbol('FINANCIAL_CONFIGURATION_REPOSITORY');

export interface FinancialConfigurationRepositoryPort {
  getOrInitializeProfile(
    ctx: ResolvedCompanyAccountingContext,
  ): Promise<CompanyFinancialProfileDto>;
  updateProfile(
    ctx: ResolvedCompanyAccountingContext,
    input: UpdateFinancialConfigurationRequest,
  ): Promise<CompanyFinancialProfileDto>;
  submitForApproval(
    ctx: ResolvedCompanyAccountingContext,
    input: SubmitFinancialConfigurationRequest,
  ): Promise<CompanyFinancialProfileDto>;
  approveConfiguration(
    ctx: ResolvedCompanyAccountingContext,
    input: ApproveFinancialConfigurationRequest,
  ): Promise<CompanyFinancialProfileDto>;
  evaluateReadiness(
    ctx: ResolvedCompanyAccountingContext,
  ): Promise<FinancialConfigurationReadinessDto>;
  listAuditEvents(
    ctx: ResolvedCompanyAccountingContext,
    query: FinancialConfigAuditQuery,
  ): Promise<OffsetPaginatedResult<FinancialConfigAuditEventDto>>;
}
