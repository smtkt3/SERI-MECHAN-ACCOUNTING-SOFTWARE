import { Inject, Injectable } from '@nestjs/common';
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
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { assertCompanyAccountingAccess } from '../../shared/application/company-scope.guard';
import {
  FINANCIAL_CONFIGURATION_REPOSITORY,
  type FinancialConfigurationRepositoryPort,
} from './financial-configuration.port';

@Injectable()
export class FinancialConfigurationService {
  constructor(
    @Inject(FINANCIAL_CONFIGURATION_REPOSITORY)
    private readonly repo: FinancialConfigurationRepositoryPort,
  ) {}

  async getConfiguration(ctx: AuthenticatedRequestContext): Promise<CompanyFinancialProfileDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.configuration.read',
      allowBranchRead: true,
    });
    return this.repo.getOrInitializeProfile(scope);
  }

  async updateConfiguration(
    ctx: AuthenticatedRequestContext,
    input: UpdateFinancialConfigurationRequest,
  ): Promise<CompanyFinancialProfileDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.configuration.manage',
      requireMfa: true,
    });
    return this.repo.updateProfile(scope, input);
  }

  async submitForApproval(
    ctx: AuthenticatedRequestContext,
    input: SubmitFinancialConfigurationRequest,
  ): Promise<CompanyFinancialProfileDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.configuration.manage',
      requireMfa: true,
    });
    return this.repo.submitForApproval(scope, input);
  }

  async approveConfiguration(
    ctx: AuthenticatedRequestContext,
    input: ApproveFinancialConfigurationRequest,
  ): Promise<CompanyFinancialProfileDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.configuration.approve',
      requireMfa: true,
    });
    return this.repo.approveConfiguration(scope, input);
  }

  async getReadiness(
    ctx: AuthenticatedRequestContext,
  ): Promise<FinancialConfigurationReadinessDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.configuration.read',
      allowBranchRead: true,
    });
    return this.repo.evaluateReadiness(scope);
  }

  async listAuditEvents(
    ctx: AuthenticatedRequestContext,
    query: FinancialConfigAuditQuery,
  ): Promise<OffsetPaginatedResult<FinancialConfigAuditEventDto>> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.configuration.read',
      allowBranchRead: true,
    });
    return this.repo.listAuditEvents(scope, query);
  }
}
