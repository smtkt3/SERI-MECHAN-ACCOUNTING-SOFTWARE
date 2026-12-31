import { Body, Controller, Get, Post, HttpCode, Query, Param } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import {
  controlAreaSchema,
  controlQuerySchema,
  controlCommandSchema,
  type ControlArea,
  type ControlQuery,
  type ControlCommand,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { RequireMinScope, RequirePermission } from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { ControlsService } from '../application/controls.service';

@ApiTags('Business controls')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'business/controls/:area', version: '1' })
export class ControlsController {
  constructor(private readonly service: ControlsService) {}
  @Get()
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({
    summary:
      'Cash, receivables, agent management, asset journals or posted receipt margin evidence',
    description:
      'For collections, sourcing accepts a single agent or walk-in customer UUID to retrieve posted ticket sourcing and ledger checks with company-wide ticket cost access. The customer parameter accepts directory or a direct customer UUID for the walk-in directory or profile. The supplier parameter accepts a supplier UUID for the posted purchase register and ticket distribution (including receipt-level allocations and supplier ledger balances) or directory for company totals. For agents supply agent (UUID), activity (overview, sales, collections, changes or history) and zero-based page for up to 50 scoped entries.',
  })
  list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('area', new ZodValidationPipe(controlAreaSchema)) area: ControlArea,
    @Query(new ZodValidationPipe(controlQuerySchema)) query: ControlQuery,
  ) {
    return this.service.run(ctx, area, { action: 'list', ...query });
  }
  @Post()
  @HttpCode(200)
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({
    summary:
      'Record a handover, independent review, agent sales hold or exception, supplier-note (staff, note, kind, due, task and version), collection call, assignment or journal evidence',
  })
  write(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('area', new ZodValidationPipe(controlAreaSchema)) area: ControlArea,
    @Body(new ZodValidationPipe(controlCommandSchema)) body: ControlCommand,
  ) {
    return this.service.run(ctx, area, body);
  }
}
