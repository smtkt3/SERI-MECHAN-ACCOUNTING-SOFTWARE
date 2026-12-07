import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  assetRegisterQuerySchema,
  assetRevisionSchema,
  type AssetRegisterQuery,
  type AssetRevision,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  RequireMinScope,
  RequirePermission,
  RequireMfa,
} from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { AssetRegisterService } from '../application/asset-register.service';

@ApiTags('Asset Register')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'assets/register', version: '1' })
export class AssetRegisterController {
  constructor(private readonly service: AssetRegisterService) {}

  @Get()
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Search company asset drafts and archived entries' })
  list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(assetRegisterQuerySchema)) query: AssetRegisterQuery,
  ) {
    return this.service.list(ctx, query);
  }

  @Post()
  @RequireMfa()
  @RequirePermission('accounting.journal.create')
  @ApiOperation({ summary: 'Save a versioned asset register entry' })
  save(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(assetRevisionSchema)) input: AssetRevision,
  ) {
    return this.service.save(ctx, input);
  }

  @Get('operations/:id')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Check the outcome of an asset register save' })
  operation(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.operation(ctx, id);
  }
}
