import { Body, Controller, Get, HttpCode, HttpStatus, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApproveFinancialConfigurationRequestSchema,
  FinancialConfigAuditQuerySchema,
  SubmitFinancialConfigurationRequestSchema,
  UpdateFinancialConfigurationRequestSchema,
  type ApproveFinancialConfigurationRequest,
  type CompanyFinancialProfileDto,
  type FinancialConfigAuditEventDto,
  type FinancialConfigAuditQuery,
  type FinancialConfigurationReadinessDto,
  type OffsetPaginatedResult,
  type SubmitFinancialConfigurationRequest,
  type UpdateFinancialConfigurationRequest,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../../common/pipes/zod-validation.pipe';
import {
  RequireMfa,
  RequireMinScope,
  RequirePermission,
} from '../../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../../core/tenancy/authenticated-context';
import { FinancialConfigurationService } from '../application/financial-configuration.service';

@ApiTags('Accounting — Financial Configuration')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'accounting/configuration', version: '1' })
export class FinancialConfigurationController {
  constructor(private readonly service: FinancialConfigurationService) {}

  @Get()
  @RequirePermission('accounting.configuration.read')
  @ApiOperation({ summary: 'Get legal company financial profile and policy version history' })
  async getConfiguration(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
  ): Promise<CompanyFinancialProfileDto> {
    return this.service.getConfiguration(ctx);
  }

  @Patch()
  @RequirePermission('accounting.configuration.manage')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Update company financial profile settings (resets approval until re-approved; MFA AAL2)',
  })
  async updateConfiguration(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(UpdateFinancialConfigurationRequestSchema))
    body: UpdateFinancialConfigurationRequest,
  ): Promise<CompanyFinancialProfileDto> {
    return this.service.updateConfiguration(ctx, body);
  }

  @Post('submit')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.configuration.manage')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary: 'Submit draft financial policies as a versioned snapshot for independent approval',
  })
  async submitForApproval(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(SubmitFinancialConfigurationRequestSchema))
    body: SubmitFinancialConfigurationRequest,
  ): Promise<CompanyFinancialProfileDto> {
    return this.service.submitForApproval(ctx, body);
  }

  @Post('approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.configuration.approve')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Independently approve a submitted financial policy version (SoD maker != approver + MFA AAL2)',
  })
  async approveConfiguration(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(ApproveFinancialConfigurationRequestSchema))
    body: ApproveFinancialConfigurationRequest,
  ): Promise<CompanyFinancialProfileDto> {
    return this.service.approveConfiguration(ctx, body);
  }

  @Get('readiness')
  @RequirePermission('accounting.configuration.read')
  @ApiOperation({
    summary:
      'Assess company financial configuration readiness separating technical setup from professional approval',
  })
  async getReadiness(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
  ): Promise<FinancialConfigurationReadinessDto> {
    return this.service.getReadiness(ctx);
  }

  @Get('audit-events')
  @RequirePermission('accounting.configuration.read')
  @ApiOperation({
    summary: 'List append-only financial configuration audit events for this company',
  })
  async listAuditEvents(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(FinancialConfigAuditQuerySchema)) query: FinancialConfigAuditQuery,
  ): Promise<OffsetPaginatedResult<FinancialConfigAuditEventDto>> {
    return this.service.listAuditEvents(ctx, query);
  }
}
