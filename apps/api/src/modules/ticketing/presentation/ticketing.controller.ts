import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ticketApprovalSchema,
  ticketCreateSchema,
  ticketIdSchema,
  ticketListSchema,
  ticketMasterCreateSchema,
  ticketMasterQuerySchema,
  ticketPartySchema,
  ticketReportQuerySchema,
  ticketReviseSchema,
  ticketVersionSchema,
} from '@erp/contracts';
import { z } from 'zod';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { RequireMinScope, RequirePermission } from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { TicketingService } from '../application/ticketing.service';

const actions = ticketIdSchema.extend({
  action: z.enum(['check', 'submit', 'approve', 'post', 'cancel']),
});
const reports = z.strictObject({ view: z.enum(['dashboard', 'receivables', 'payables']) });
const lookup = z.strictObject({ search: z.string().trim().max(100).optional() });
const operation = z.strictObject({ operationId: z.uuid() });
const idPipe = new ZodValidationPipe(ticketIdSchema);
const reportPipe = new ZodValidationPipe(ticketReportQuerySchema);
const partyPipe = new ZodValidationPipe(ticketPartySchema);

@ApiTags('Travel — Ticketing and collections')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'travel/ticketing', version: '1' })
export class TicketingController {
  constructor(private readonly service: TicketingService) {}

  @Get('masters')
  @ApiOperation({ summary: 'List the company route, carrier, sector or source catalog' })
  @RequirePermission('travel.master.read')
  masters(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(ticketMasterQuerySchema))
    input: z.output<typeof ticketMasterQuerySchema>,
  ) {
    return this.service.master(ctx, 'list', input);
  }

  @Post('masters')
  @ApiOperation({ summary: 'Add a scoped master entry with an idempotent operation identifier' })
  @RequirePermission('travel.master.manage')
  createMaster(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(ticketMasterCreateSchema))
    input: z.output<typeof ticketMasterCreateSchema>,
  ) {
    return this.service.master(ctx, 'create', input);
  }

  @Get('masters/operations/:id')
  @ApiOperation({ summary: 'Reconcile a master entry creation attempt for its original actor' })
  @RequirePermission('travel.master.manage')
  masterOperation(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
  ) {
    return this.service.master(ctx, 'operation', { operationId: id });
  }

  @Get('lookups')
  @RequirePermission('travel.master.read')
  lookups(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(lookup)) input: z.output<typeof lookup>,
  ) {
    return this.service.read(ctx, 'lookups', null, input);
  }

  @Post('parties')
  @RequirePermission('travel.master.manage')
  party(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(partyPipe) input: z.output<typeof ticketPartySchema>,
  ) {
    return this.service.write(ctx, 'party-create', null, input);
  }

  @Patch('parties/:id')
  @RequirePermission('travel.master.manage')
  editParty(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
    @Body(partyPipe) input: z.output<typeof ticketPartySchema>,
  ) {
    return this.service.write(ctx, 'party-edit', id, input);
  }

  @Post('parties/:id/disable')
  @HttpCode(200)
  @RequirePermission('travel.master.manage')
  disableParty(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
    @Body(new ZodValidationPipe(operation)) input: z.output<typeof operation>,
  ) {
    return this.service.write(ctx, 'party-disable', id, input);
  }

  @Get('documents')
  @RequirePermission('travel.ticketing.read')
  list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(ticketListSchema)) input: z.output<typeof ticketListSchema>,
  ) {
    return this.service.read(ctx, 'documents', null, input);
  }

  @Get('documents/:id')
  @RequirePermission('travel.ticketing.read')
  document(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
  ) {
    return this.service.read(ctx, 'document', id);
  }

  @Post('documents')
  @RequirePermission('travel.ticketing.read')
  create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(ticketCreateSchema)) input: z.output<typeof ticketCreateSchema>,
  ) {
    return this.service.write(ctx, 'create', null, input, input.draft);
  }

  @Patch('documents/:id')
  @RequirePermission('travel.ticketing.read')
  revise(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
    @Body(new ZodValidationPipe(ticketReviseSchema)) input: z.output<typeof ticketReviseSchema>,
  ) {
    return this.service.write(ctx, 'revise', id, input, input.draft);
  }

  @Post('documents/:id/:action')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.read')
  action(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(actions)) params: z.output<typeof actions>,
    @Body() value: unknown,
  ) {
    const schema = params.action === 'approve' ? ticketApprovalSchema : ticketVersionSchema;
    const input = new ZodValidationPipe(schema).transform(value);
    return this.service.write(ctx, params.action, params.id, input);
  }

  @Get('operations/:id')
  @RequirePermission('travel.ticketing.read')
  operation(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
  ) {
    return this.service.read(ctx, 'operation', id);
  }

  @Get('open-items/:id')
  @RequirePermission('travel.ticketing.collect')
  items(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
  ) {
    return this.service.read(ctx, 'open-items', id);
  }

  @Get('reports/:view')
  @RequirePermission('travel.reporting.read')
  report(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(reports)) { view }: z.output<typeof reports>,
    @Query(reportPipe) input: z.output<typeof ticketReportQuerySchema>,
  ) {
    return this.service.report(ctx, view, null, input);
  }

  @Get('statements/:id')
  @RequirePermission('travel.reporting.read')
  statement(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
    @Query(reportPipe) input: z.output<typeof ticketReportQuerySchema>,
  ) {
    return this.service.report(ctx, 'statement', id, input);
  }
}
