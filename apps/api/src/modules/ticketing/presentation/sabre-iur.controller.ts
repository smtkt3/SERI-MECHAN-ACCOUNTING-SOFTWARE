import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import {
  iurDeliverySchema,
  iurDraftSchema,
  iurPageQuerySchema,
  sabreObservationIdSchema,
  type IurDelivery,
  type IurDraft,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { RequireMinScope, RequirePermission } from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { SabreIurService } from '../application/sabre-iur.service';

@ApiTags('Travel — Sabre IUR')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'travel/ticketing/iur', version: '1' })
export class SabreIurController {
  constructor(private readonly service: SabreIurService) {}
  @Post('receive')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({ summary: 'Accept one fingerprinted IUR summary from the bound office feed' })
  receive(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(iurDeliverySchema)) input: IurDelivery,
  ) {
    return this.service.receive(ctx, input);
  }
  @Get()
  @RequirePermission('travel.ticketing.read')
  @ApiOperation({ summary: 'List scoped IUR deliveries and exact customer matches' })
  list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(iurPageQuerySchema)) query: { cursor?: string },
  ) {
    return this.service.list(ctx, query.cursor);
  }
  @Get(':id')
  @RequirePermission('travel.ticketing.read')
  @ApiOperation({ summary: 'Review one IUR delivery' })
  detail(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(sabreObservationIdSchema)) p: { id: string },
  ) {
    return this.service.detail(ctx, p.id);
  }
  @Post(':id/draft')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({ summary: 'Save a reviewed original ticket sale and link it to its IUR' })
  draft(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(sabreObservationIdSchema)) p: { id: string },
    @Body(new ZodValidationPipe(iurDraftSchema)) input: IurDraft,
  ) {
    return this.service.draft(ctx, p.id, input);
  }
}
