import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApplyAccountTemplateRequestSchema,
  IDEMPOTENCY_KEY_HEADER,
  UuidParamSchema,
  type ApplyAccountTemplateRequest,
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
import type {
  AccountTemplateApplyResultDto,
  AccountTemplatePreviewDto,
  AccountTemplateSummaryDto,
} from '../application/account-template.port';
import { AccountTemplatesService } from '../application/account-templates.service';

@ApiTags('Accounting — Account Templates')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'accounting/account-templates', version: '1' })
export class AccountTemplatesController {
  constructor(private readonly service: AccountTemplatesService) {}

  @Get()
  @RequirePermission('accounting.account.read')
  @ApiOperation({ summary: 'List version-controlled illustrative Chart of Accounts templates' })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly AccountTemplateSummaryDto[] }> {
    return this.service.list(ctx);
  }

  @Post(':id/preview')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.account.read')
  @ApiOperation({
    summary: 'Preview template accounts and detect conflicts without modifying the company COA',
  })
  async preview(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
  ): Promise<AccountTemplatePreviewDto> {
    return this.service.preview(ctx, id);
  }

  @Post(':id/apply')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('accounting.account.import')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Atomically and idempotently apply an account template to the active legal company (MFA AAL2)',
  })
  async apply(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(ApplyAccountTemplateRequestSchema))
    body: ApplyAccountTemplateRequest,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey?: string,
  ): Promise<AccountTemplateApplyResultDto> {
    return this.service.apply(ctx, id, body, idempotencyKey);
  }
}
