import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  UpsertPostingMappingsRequestSchema,
  type PostingAccountMappingDto,
  type UpsertPostingMappingsRequest,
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
import { PostingConfigurationService } from '../application/posting-configuration.service';

@ApiTags('Accounting — Posting Configuration Registry')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'accounting/posting-configuration', version: '1' })
export class PostingConfigurationController {
  constructor(private readonly service: PostingConfigurationService) {}

  @Get()
  @RequirePermission('accounting.configuration.read')
  @ApiOperation({
    summary:
      'List company posting-account mappings prepared for Phase 05+ automated accounting modules',
  })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly PostingAccountMappingDto[] }> {
    return this.service.list(ctx);
  }

  @Patch()
  @RequirePermission('accounting.posting_config.manage')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Register or update company posting-account mappings (no journal posting occurs in Phase 04; MFA AAL2)',
  })
  async upsert(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(UpsertPostingMappingsRequestSchema))
    body: UpsertPostingMappingsRequest,
  ): Promise<{ items: readonly PostingAccountMappingDto[] }> {
    return this.service.upsert(ctx, body);
  }
}
