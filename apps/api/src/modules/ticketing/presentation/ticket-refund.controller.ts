import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ticketIdSchema,
  saveRefundRuleDraftSchema,
  ticketRefundTransitionSchema,
  ticketCompareDatesSchema,
  ticketRefundDiscardSchema,
  ticketRefundListSchema,
  ticketRefundSaveSchema,
  ticketRefundSourceQuerySchema,
  type TicketCompareDates,
} from '@erp/contracts';
import { z } from 'zod';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  RequireMfa,
  RequireMinScope,
  RequirePermission,
} from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { TicketingService } from '../application/ticketing.service';

const idPipe = new ZodValidationPipe(ticketIdSchema);
const savePipe = new ZodValidationPipe(ticketRefundSaveSchema);

@ApiTags('Travel — Refunds')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'travel/ticketing/refunds', version: '1' })
export class TicketRefundController {
  constructor(private readonly service: TicketingService) {}

  @Get('rule')
  @RequirePermission('travel.ticketing.cost')
  @ApiOperation({ summary: 'Read the company refund rule proposal for finance review' })
  rule(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.refund(ctx, 'rule', null);
  }

  @Get('rule/finance-review')
  @RequirePermission('accounting.configuration.read')
  @ApiOperation({
    summary: 'Read the commercial refund proposal as a company finance preparer or approver',
  })
  financeRule(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.financeRefundRule(ctx);
  }

  @Patch('rule')
  @RequireMfa()
  @RequirePermission('accounting.posting_config.manage')
  @ApiOperation({ summary: 'Save a revision of the unapproved refund rule proposal' })
  saveRule(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(saveRefundRuleDraftSchema))
    proposal: z.output<typeof saveRefundRuleDraftSchema>,
  ) {
    return this.service.refund(ctx, 'save-rule', null, proposal);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({ summary: 'Submit the selected refund revision' })
  submit(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) path: { id: string },
    @Body(new ZodValidationPipe(ticketRefundTransitionSchema))
    input: z.output<typeof ticketRefundTransitionSchema>,
  ) {
    return this.service.refund(ctx, 'submit', path.id, input);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.approve')
  @ApiOperation({ summary: 'Approve the selected refund revision' })
  approve(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) path: { id: string },
    @Body(new ZodValidationPipe(ticketRefundTransitionSchema))
    input: z.output<typeof ticketRefundTransitionSchema>,
  ) {
    return this.service.refund(ctx, 'approve', path.id, input);
  }

  @Post(':id/post')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.post')
  @ApiOperation({ summary: 'Post the selected refund revision' })
  post(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) path: { id: string },
    @Body(new ZodValidationPipe(ticketRefundTransitionSchema))
    input: z.output<typeof ticketRefundTransitionSchema>,
  ) {
    return this.service.refund(ctx, 'post', path.id, input);
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({ summary: 'Withdraw the selected refund revision' })
  withdraw(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) path: { id: string },
    @Body(new ZodValidationPipe(ticketRefundTransitionSchema))
    input: z.output<typeof ticketRefundTransitionSchema>,
  ) {
    return this.service.refund(ctx, 'withdraw', path.id, input);
  }

  @Get('compare')
  @RequirePermission('travel.ticketing.cost')
  @ApiOperation({ summary: 'Read the latest active refund ticket lines by refund entry date' })
  compare(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(ticketCompareDatesSchema)) dates: TicketCompareDates,
  ) {
    return this.service.compareRefunds(ctx, dates);
  }

  @Post('search')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.cost')
  @ApiOperation({ summary: 'List the current refund revisions for the company' })
  list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(ticketRefundListSchema))
    input: z.output<typeof ticketRefundListSchema>,
  ) {
    return this.service.refund(ctx, 'list', null, input);
  }

  @Post('sources/search')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.cost')
  @ApiOperation({ summary: 'Find posted ticket sale receipts by receipt number or PNR' })
  sources(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(ticketRefundSourceQuerySchema))
    input: z.output<typeof ticketRefundSourceQuerySchema>,
  ) {
    return this.service.refund(ctx, 'sources', null, input);
  }

  @Get('sources/:id')
  @RequirePermission('travel.ticketing.cost')
  @ApiOperation({
    summary: 'Load ticket-only balances and separately refundable services for each issued ticket',
  })
  source(@CurrentAuth() ctx: AuthenticatedRequestContext, @Param(idPipe) path: { id: string }) {
    return this.service.refund(ctx, 'source', path.id);
  }

  @Get('options')
  @RequirePermission('travel.ticketing.cost')
  @ApiOperation({ summary: 'List refund account choices and company fiscal years' })
  options(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.refund(ctx, 'options', null);
  }

  @Get('operations/:id')
  @RequirePermission('travel.ticketing.cost')
  @ApiOperation({ summary: 'Reconcile the current actor’s refund operation' })
  operation(@CurrentAuth() ctx: AuthenticatedRequestContext, @Param(idPipe) path: { id: string }) {
    return this.service.refund(ctx, 'operation', path.id);
  }

  @Get(':id')
  @RequirePermission('travel.ticketing.cost')
  @ApiOperation({ summary: 'Open the latest refund revision' })
  detail(@CurrentAuth() ctx: AuthenticatedRequestContext, @Param(idPipe) path: { id: string }) {
    return this.service.refund(ctx, 'detail', path.id);
  }

  @Post()
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({
    summary: 'Save an unposted refund draft linked to a posted receipt',
    description:
      'Use pricing.plan and the current sale stamp for mixed bookings. Lines identify the ticket and optional serviceIndex, expected recovery and confirmed supplierCredit. Send confirmed payouts individually. Link later settlements with parentId. The legacy single-service format remains readable.',
  })
  create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(savePipe) input: z.output<typeof ticketRefundSaveSchema>,
  ) {
    return this.service.refund(ctx, 'save', null, input);
  }

  @Patch(':id')
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({ summary: 'Save a version-checked revision of an existing refund draft' })
  revise(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) path: { id: string },
    @Body(savePipe) input: z.output<typeof ticketRefundSaveSchema>,
  ) {
    return this.service.refund(ctx, 'save', path.id, input);
  }

  @Post(':id/discard')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({ summary: 'Discard a version-checked draft while retaining its history' })
  discard(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) path: { id: string },
    @Body(new ZodValidationPipe(ticketRefundDiscardSchema))
    input: z.output<typeof ticketRefundDiscardSchema>,
  ) {
    return this.service.refund(ctx, 'discard', path.id, input);
  }
}
