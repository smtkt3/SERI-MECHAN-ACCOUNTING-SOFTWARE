import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  UpsertControlAccountsRequestSchema,
  type ControlAccountMappingDto,
  type UpsertControlAccountsRequest,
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
import { ControlAccountsService } from '../application/control-accounts.service';

@ApiTags('Accounting — Control Accounts')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'accounting/control-accounts', version: '1' })
export class ControlAccountsController {
  constructor(private readonly service: ControlAccountsService) {}

  @Get()
  @RequirePermission('accounting.configuration.read')
  @ApiOperation({ summary: 'List company-specific financial control-account mappings' })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly ControlAccountMappingDto[] }> {
    return this.service.list(ctx);
  }

  @Patch()
  @RequirePermission('accounting.control_account.manage')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Configure company-specific control-account mappings (validates active posting account & classification; MFA AAL2)',
  })
  async upsert(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(UpsertControlAccountsRequestSchema))
    body: UpsertControlAccountsRequest,
  ): Promise<{ items: readonly ControlAccountMappingDto[] }> {
    return this.service.upsert(ctx, body);
  }
}
