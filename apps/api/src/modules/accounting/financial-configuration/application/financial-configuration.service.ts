import { Inject, Injectable } from '@nestjs/common';
import type { ApproveRefundPolicy, SubmitRefundPolicy, RefundPolicySettings } from '@erp/contracts';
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

  refundSettings(ctx: AuthenticatedRequestContext): Promise<RefundPolicySettings> {
    return this.repo.refundSettings(
      assertCompanyAccountingAccess(ctx, { requiredPermission: 'accounting.configuration.read' }),
    );
  }

  async submitRefundPolicy(ctx: AuthenticatedRequestContext, input: SubmitRefundPolicy) {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.configuration.manage',
      requireMfa: true,
    });
    await this.repo.submitForApproval(scope, input, input);
  }

  async approveRefundPolicy(
    ctx: AuthenticatedRequestContext,
    input: ApproveRefundPolicy,
    permission:
      | 'accounting.configuration.approve'
      | 'accounting.refund_policy.approve' = 'accounting.configuration.approve',
  ) {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: permission,
      requireMfa: true,
    });
    await this.repo.approveConfiguration(
      scope,
      {
        policyVersionId: input.policyVersionId,
        professionalApprovalStatus: 'approved',
        professionalApprovalRef: input.professionalApprovalRef,
        reason: 'Approved refund posting policy in Settings',
      },
      input,
    );
  }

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
