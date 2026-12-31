import {
  receiptLossQuerySchema,
  receiptLossReadSchema,
  receiptUserQuerySchema,
  receiptUserSaveSchema,
  commissionQuerySchema,
  saveReceiptPricingSchema,
} from '@erp/contracts';
import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  supplierItemQuerySchema,
  AgentAdvanceDraftSchema,
  AgentAdvanceQuerySchema,
  type AgentAdvanceCommand,
  cashCustomerQuerySchema,
  cashCustomerPhoneLookupSchema,
  cashCustomerSearchSchema,
  cashCustomerProfileQuerySchema,
  type CashCustomerQuery,
  commercialListSchema,
  commercialPathSchema,
  commercialSaveSchema,
  MyInvoisSandboxStatusQuerySchema,
  receivingMappingSchema,
  ticketCollectionApprovalSchema,
  ticketApprovalSchema,
  ticketCompareDatesSchema,
  TicketChangeRequestSchema,
  type TicketChangeRequest,
  ticketCompareQuerySchema,
  ticketDocumentCreateSchema,
  ticketIdSchema,
  ticketListSchema,
  ticketIssuanceQuerySchema,
  type TicketIssuanceQuery,
  ticketMasterCreateSchema,
  routineEntrySchema,
  partyTransferSchema,
  cardActionSchema,
  partyCreditSchema,
  routinePartyFormSchema,
  ticketMasterEditSchema,
  ticketMasterQuerySchema,
  ticketPartySchema,
  ticketReportQuerySchema,
  ticketSaleRegisterQuerySchema,
  ticketReviseSchema,
  receiptControlSchema,
  receiptControlQuerySchema,
  ticketVersionSchema,
} from '@erp/contracts';
import { z } from 'zod';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  CheckMfaInUseCase,
  RequireMfa,
  RequireMinScope,
  RequirePermission,
} from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { TicketingService } from '../application/ticketing.service';
import { MyInvoisStatusService } from '../application/myinvois-status.service';
import { TicketChangeService } from '../application/ticket-change.service';
import { AgentAdvanceService } from '../application/agent-advance.service';

const actions = ticketIdSchema.extend({
  action: z.enum(['check', 'submit', 'approve', 'post', 'cancel', 'withdraw']),
});
const reports = z.strictObject({ view: z.enum(['dashboard', 'receivables', 'payables']) });
const lookup = z.strictObject({
  supplierDirectory: z.literal('true').optional(),
  search: z.string().trim().max(100).optional(),
});
const operation = z.strictObject({ operationId: z.uuid() });
const idPipe = new ZodValidationPipe(ticketIdSchema);
const reportPipe = new ZodValidationPipe(ticketReportQuerySchema);
const partyPipe = new ZodValidationPipe(ticketPartySchema);

@ApiTags('Travel — Ticketing and collections')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'travel/ticketing', version: '1' })
export class TicketingController {
  constructor(
    private readonly service: TicketingService,
    private readonly myInvois: MyInvoisStatusService,
    private readonly ticketChanges: TicketChangeService,
    private readonly advances: AgentAdvanceService,
  ) {}

  @Get('receipt-losses')
  @RequirePermission('travel.reporting.read')
  @ApiOperation({ summary: 'Company owner below-cost sales report and unread alerts' })
  receiptLosses(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(receiptLossQuerySchema))
    query: z.output<typeof receiptLossQuerySchema>,
  ) {
    return this.service.receiptLosses(ctx, 'report', query);
  }

  @Post('receipt-losses')
  @RequirePermission('travel.reporting.read')
  @ApiOperation({ summary: 'Mark selected owner loss alerts as read' })
  readReceiptLosses(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(receiptLossReadSchema))
    input: z.output<typeof receiptLossReadSchema>,
  ) {
    return this.service.receiptLosses(ctx, 'ack', input);
  }

  @Get('receipt-permissions')
  @RequirePermission('identity.role.assign')
  @ApiOperation({
    summary: 'Read the company owner’s receipt permissions for one active staff member',
  })
  receiptPermissions(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(receiptUserQuerySchema))
    input: z.output<typeof receiptUserQuerySchema>,
  ) {
    return this.service.receiptPermissions(ctx, 'read', input);
  }

  @Post('receipt-permissions')
  @RequirePermission('identity.role.assign')
  @RequireMfa()
  @ApiOperation({ summary: 'Record a new version of the selected user’s receipt permissions' })
  saveReceiptPermissions(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(receiptUserSaveSchema))
    input: z.output<typeof receiptUserSaveSchema>,
  ) {
    return this.service.receiptPermissions(ctx, 'save', input);
  }

  @Get('receipt-pricing')
  @RequirePermission('platform.company.update')
  @ApiOperation({
    summary: 'Read the current company receipt input method and AIT calculation defaults',
  })
  pricing(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.pricing(ctx);
  }

  @Post('receipt-pricing')
  @RequirePermission('platform.company.update')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Append a version of the company receipt pricing preference without changing posting policy',
  })
  savePricing(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(saveReceiptPricingSchema))
    input: z.output<typeof saveReceiptPricingSchema>,
  ) {
    return this.service.pricing(ctx, input);
  }

  @Get('commission-tax')
  @RequirePermission('travel.reporting.read')
  @ApiOperation({
    summary:
      'Read posted ticket margins, inclusive tax, recorded commissions and refunds by issue date',
  })
  commissionTax(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(commissionQuerySchema))
    query: z.output<typeof commissionQuerySchema>,
  ) {
    return this.service.commissionTax(ctx, query);
  }

  @Get('vouchers')
  @RequirePermission('travel.ticketing.cost')
  @ApiOperation({ summary: 'List saved commercial vouchers, including tax invoice drafts' })
  vouchers(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(commercialListSchema))
    input: z.output<typeof commercialListSchema>,
  ) {
    return this.service.commercialVoucher(ctx, 'list', input);
  }

  @Get('vouchers/:id')
  @RequirePermission('travel.ticketing.cost')
  @ApiOperation({ summary: 'Read the latest scoped voucher revision' })
  voucher(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(commercialPathSchema))
    input: z.output<typeof commercialPathSchema>,
  ) {
    return this.service.commercialVoucher(ctx, 'detail', input);
  }

  @Post('vouchers/:id/myinvois-sandbox-status')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.cost')
  @ApiOperation({ summary: 'Verify the sandbox document status for a saved Malaysian Tax Invoice' })
  sandboxStatus(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(commercialPathSchema)) path: z.output<typeof commercialPathSchema>,
    @Body(new ZodValidationPipe(MyInvoisSandboxStatusQuerySchema))
    query: z.output<typeof MyInvoisSandboxStatusQuerySchema>,
  ) {
    return this.myInvois.status(ctx, path.id, query);
  }

  @Post('vouchers')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({
    summary: 'Save an immutable hotel invoice, incentive invoice or quotation revision',
  })
  saveVoucher(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(commercialSaveSchema)) input: z.output<typeof commercialSaveSchema>,
  ) {
    return this.service.commercialVoucher(ctx, 'save', input);
  }

  @Post('sales-register')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Search company ticket sale receipts and view collection balances',
    description:
      'Filter by receiptNumber, partyKind, bookingType (FIT, GROUP or unclassified), or status. Use pending_accounting for numbered receipts awaiting posting. ' +
      'With reporting and cost access, pass ancillaryGroup and a date range to aggregate issued services across all matching posted receipts. ' +
      'Set includeSnapshot to false only for browsing. Printing requires the default full-result snapshot on every page.',
  })
  @RequirePermission('travel.ticketing.read')
  salesRegister(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(ticketSaleRegisterQuerySchema))
    input: z.output<typeof ticketSaleRegisterQuerySchema>,
  ) {
    return this.service.salesRegister(ctx, input);
  }

  @Get('documents/:id/ticket-changes')
  @RequirePermission('travel.ticketing.read')
  @ApiOperation({ summary: 'Read the saved ticket change drafts linked to a posted receipt' })
  ticketChangeDrafts(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) path: z.output<typeof ticketIdSchema>,
  ) {
    return this.ticketChanges.list(ctx, path.id);
  }

  @Get('parties/:id/advance-drafts')
  @RequirePermission('travel.ticketing.collect')
  @ApiOperation({ summary: 'List a company agent’s recorded advance drafts' })
  agentAdvanceDrafts(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) path: z.output<typeof ticketIdSchema>,
    @Query(new ZodValidationPipe(AgentAdvanceQuerySchema))
    query: z.output<typeof AgentAdvanceQuerySchema>,
  ) {
    return this.advances.list(ctx, path.id, query.code);
  }

  @Post('parties/:id/advance-drafts')
  @RequirePermission('travel.ticketing.collect')
  @ApiOperation({ summary: 'Record a cash or bank advance draft before allocating it to tickets' })
  saveAgentAdvance(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) path: z.output<typeof ticketIdSchema>,
    @Body(new ZodValidationPipe(AgentAdvanceDraftSchema)) command: AgentAdvanceCommand,
  ) {
    return this.advances.save(ctx, path.id, command);
  }

  @Post('documents/:id/ticket-changes')
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({
    summary: 'Save a linked reissue, void or extra service draft for finance review',
  })
  saveTicketChange(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) path: z.output<typeof ticketIdSchema>,
    @Body(new ZodValidationPipe(TicketChangeRequestSchema)) input: TicketChangeRequest,
  ) {
    return this.ticketChanges.save(ctx, path.id, input);
  }

  @Get('compare')
  @ApiOperation({ summary: 'Read posted original ticket costs for company reconciliation' })
  @RequirePermission('travel.ticketing.cost')
  compare(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(ticketCompareQuerySchema))
    input: z.output<typeof ticketCompareQuerySchema>,
  ) {
    return this.service.compare(ctx, 'rows', input);
  }

  @Get('compare/sources')
  @ApiOperation({ summary: 'List source choices for company ticket reconciliation' })
  @RequirePermission('travel.ticketing.cost')
  compareSources(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(ticketCompareDatesSchema))
    input: z.output<typeof ticketCompareDatesSchema>,
  ) {
    return this.service.compare(ctx, 'sources', input);
  }

  // The separate rehearsal endpoints also require manage permission in the service and database.
  @Get('masters/routine')
  @RequirePermission('travel.master.read')
  @ApiOperation({ summary: 'Check whether the HQ directory rehearsal is active' })
  routineStatus(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.master(ctx, 'routine-status', {});
  }

  @Post('masters/routine')
  @RequirePermission('travel.master.read')
  @ApiOperation({ summary: 'Save ordinary directory fields during the approved HQ rehearsal' })
  routineSave(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(routineEntrySchema)) input: z.output<typeof routineEntrySchema>,
  ) {
    return this.service.master(ctx, 'routine-save', input);
  }

  @Post('masters/routine/parties')
  @RequirePermission('travel.master.read')
  @ApiOperation({
    summary: 'Save an authorised Master Entry agent or customer and encrypted profile',
  })
  routineParty(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(routinePartyFormSchema))
    input: z.output<typeof routinePartyFormSchema>,
  ) {
    const { id, ...party } = input;
    return this.service.saveParty(ctx, id ?? null, party, true);
  }

  @Get('masters/routine/parties/:id/profile')
  @RequirePermission('travel.master.read')
  @ApiOperation({ summary: 'Read an authorised Master Entry agent or customer profile' })
  routineProfile(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
  ) {
    return this.service.partyProfile(ctx, id, true);
  }

  @Get('masters/routine/operations/:id')
  @RequirePermission('travel.master.read')
  @ApiOperation({ summary: 'Reconcile the current staff member’s directory operation' })
  routineOperation(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
  ) {
    return this.service.master(ctx, 'routine-operation', { operationId: id });
  }

  @Get('masters/receipt-options')
  @RequirePermission('travel.master.read')
  @ApiOperation({ summary: 'Read the source, route, carrier and sector options for a receipt' })
  receiptOptions(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.master(ctx, 'receipt-options', {});
  }

  @Get('masters')
  @ApiOperation({ summary: 'List the company route, carrier, sector, source or hotel catalog' })
  @RequirePermission('travel.master.read')
  masters(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(ticketMasterQuerySchema))
    input: z.output<typeof ticketMasterQuerySchema>,
  ) {
    return this.service.master(ctx, 'list', input);
  }

  @Post('masters')
  @CheckMfaInUseCase()
  @ApiOperation({ summary: 'Add a scoped master entry with an idempotent operation identifier' })
  @RequirePermission('travel.master.manage')
  createMaster(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(ticketMasterCreateSchema))
    input: z.output<typeof ticketMasterCreateSchema>,
  ) {
    return this.service.master(ctx, 'create', input);
  }

  @Patch('masters')
  @CheckMfaInUseCase()
  @RequirePermission('travel.master.manage')
  @ApiOperation({ summary: 'Save a versioned update to a company master record' })
  editMaster(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(ticketMasterEditSchema))
    input: z.output<typeof ticketMasterEditSchema>,
  ) {
    return this.service.master(ctx, 'edit', input);
  }

  @Get('masters/operations/:id')
  @CheckMfaInUseCase()
  @ApiOperation({ summary: 'Reconcile a master entry save for its original actor' })
  @RequirePermission('travel.master.manage')
  masterOperation(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
  ) {
    return this.service.master(ctx, 'operation', { operationId: id });
  }

  @Post('collection-policy/approval')
  @RequirePermission('accounting.configuration.read')
  @RequireMfa()
  @ApiOperation({
    summary: 'Approve or revoke automatic collections for the active direct-sale policy',
  })
  approveCollectionPolicy(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(ticketCollectionApprovalSchema))
    input: z.output<typeof ticketCollectionApprovalSchema>,
  ) {
    return this.service.approveCollectionPolicy(ctx, input);
  }

  @Post('receiving-accounts')
  @CheckMfaInUseCase()
  @RequirePermission('accounting.posting_config.manage')
  @ApiOperation({
    summary: 'Configure a scoped cash or bank receiving account and its effective date',
  })
  mapReceivingAccount(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(receivingMappingSchema))
    input: z.output<typeof receivingMappingSchema>,
  ) {
    return this.service.configureReceivingAccount(ctx, input);
  }

  @Get('cards/options')
  @RequirePermission('travel.master.read')
  @ApiOperation({ summary: 'Read the receiving bank defaults for ticket payments' })
  cardOptions(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.cards(ctx, 'options');
  }

  @Get('cards/settings')
  @RequirePermission('accounting.posting_config.manage')
  @ApiOperation({
    summary: 'Eligible clearing assets and service charge expenses for this company',
  })
  cardSettings(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.cards(ctx, 'settings');
  }

  @Get('cards')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Branch-scoped card collection and settlement history' })
  cardRegister(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.cards(ctx, 'register');
  }

  @Get('cards/operations/:id')
  @RequirePermission('travel.master.read')
  @ApiOperation({ summary: 'Reconcile a card operation for the current actor' })
  cardOperation(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
  ) {
    return this.service.cards(ctx, 'operation', id);
  }

  @Post('cards')
  @HttpCode(200)
  @CheckMfaInUseCase()
  @RequirePermission('travel.master.read')
  @ApiOperation({
    summary: 'Configure cards, record a settlement, change an expected date or report a dispute',
  })
  cardAction(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(cardActionSchema)) input: z.output<typeof cardActionSchema>,
  ) {
    return this.service.card(ctx, input);
  }

  @Get('credits')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({
    summary: 'Branch balances, eligible open receipts and independent return reviews',
  })
  credits(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.credits(ctx);
  }

  @Post('credits')
  @HttpCode(200)
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Post an advance or offset, reserve a return, review or pay it' })
  credit(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(partyCreditSchema)) input: z.output<typeof partyCreditSchema>,
  ) {
    return this.service.credit(ctx, input);
  }

  @Get('party-transfers')
  @RequirePermission('accounting.journal.approve')
  @ApiOperation({ summary: 'Pending company-wide payable and receivable transfers' })
  partyTransfers(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.partyTransfers(ctx);
  }

  @Post('party-transfers')
  @HttpCode(200)
  @RequirePermission('accounting.journal.approve')
  @ApiOperation({
    summary: 'Independently approve and post, reject or withdraw a control transfer',
  })
  decideTransfer(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(partyTransferSchema)) input: z.output<typeof partyTransferSchema>,
  ) {
    return this.service.decideTransfer(ctx, input);
  }

  @Get('receipt-controls')
  @ApiOperation({
    summary: 'Review scoped receipt corrections, staff history and correction settings',
  })
  @RequirePermission('travel.ticketing.read')
  receiptControls(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(receiptControlQuerySchema))
    query: z.output<typeof receiptControlQuerySchema>,
  ) {
    return this.service.receiptControls(ctx, query);
  }
  @Post('receipt-controls')
  @HttpCode(200)
  @ApiOperation({ summary: 'Preview, submit or independently review an exact receipt correction' })
  @RequirePermission('travel.ticketing.read')
  receiptControl(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(receiptControlSchema)) input: z.output<typeof receiptControlSchema>,
  ) {
    return this.service.receiptControl(ctx, input);
  }
  @Get('lookups')
  @ApiOperation({
    summary:
      'List company parties and receiving accounts with optional supplier and source mappings',
  })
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
    return this.service.saveParty(ctx, null, input);
  }

  @Patch('parties/:id')
  @RequirePermission('travel.master.manage')
  editParty(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
    @Body(partyPipe) input: z.output<typeof ticketPartySchema>,
  ) {
    return this.service.saveParty(ctx, id, input);
  }

  @Get('parties/:id/profile')
  @RequirePermission('travel.master.manage')
  @ApiOperation({ summary: 'Read the private party profile in an MFA verified session' })
  partyProfile(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
  ) {
    return this.service.partyProfile(ctx, id);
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
  @ApiOperation({ summary: 'Read a ticketing document and its company-scoped actor display names' })
  @RequirePermission('travel.ticketing.read')
  document(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
  ) {
    return this.service.read(ctx, 'document', id);
  }

  @Post('documents')
  @ApiOperation({
    summary:
      'Record a sale, save a draft or post an eligible receipt or supplier payment with postVoucher',
    description:
      'Sale line sell and cost are inclusive. Optional ancillaries on each passenger itemize the included service costs, selling amounts and agency fees, in receipt currency.',
  })
  @RequirePermission('travel.ticketing.read')
  create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(ticketDocumentCreateSchema))
    input: z.output<typeof ticketDocumentCreateSchema>,
  ) {
    if ('createWalkInCustomer' in input) return this.service.createWalkInSale(ctx, input);
    return this.service.write(ctx, 'create', null, input, input.draft);
  }

  @Patch('documents/:id')
  @ApiOperation({
    summary:
      'Revise a draft, correct a receipt or post a versioned ancillary or reissue on the same receipt',
  })
  @RequirePermission('travel.ticketing.read')
  revise(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
    @Body(new ZodValidationPipe(ticketReviseSchema)) input: z.output<typeof ticketReviseSchema>,
  ) {
    return this.service.write(
      ctx,
      'postChange' in input
        ? 'post-change'
        : 'correctReceipt' in input
          ? 'correct-receipt'
          : 'revise',
      id,
      input,
      'postChange' in input ? { kind: 'sale' } : input.draft,
    );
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

  @Get('supplier-items/:id')
  @RequirePermission('travel.ticketing.pay')
  @ApiOperation({ summary: 'Find posted supplier obligations with available payment capacity' })
  supplierItems(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
    @Query(new ZodValidationPipe(supplierItemQuerySchema))
    input: z.output<typeof supplierItemQuerySchema>,
  ) {
    return this.service.read(ctx, 'supplier-items', id, input);
  }

  @Get('collection-sources')
  @RequirePermission('travel.ticketing.collect')
  @ApiOperation({
    summary: 'Search eligible customer obligations by receipt number or billed customer',
  })
  collectionSources(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(lookup)) query: z.output<typeof lookup>,
  ) {
    return this.service.read(ctx, 'collection-sources', null, query);
  }

  @Get('collection-sources/:id')
  @RequirePermission('travel.ticketing.collect')
  @ApiOperation({
    summary: 'Review one authorized open obligation and its available collection plan',
  })
  collectionSource(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
  ) {
    return this.service.read(ctx, 'collection-source', id);
  }

  @Get('open-items/:id')
  @RequirePermission('travel.ticketing.collect')
  items(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
  ) {
    return this.service.read(ctx, 'open-items', id);
  }

  @Get('reports/ticket-issuance')
  @RequirePermission('travel.reporting.read')
  @ApiOperation({
    summary: 'Count recorded issued tickets by billed agent, staff and airline for one day',
  })
  @ApiQuery({ name: 'date', required: true, schema: { type: 'string', format: 'date' } })
  @ApiOkResponse({
    description:
      'Daily ticket counts by booking type, airline, agent and staff. Filter by branch and bookingType (FIT, GROUP or unclassified).',
  })
  ticketIssuance(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(ticketIssuanceQuerySchema)) input: TicketIssuanceQuery,
  ) {
    return this.service.ticketIssuance(ctx, input);
  }

  @Get('reports/:view')
  @ApiOperation({
    summary:
      'Read company balances or the dashboard with weekly, monthly and yearly posted ticket sales through the activity end date',
  })
  @RequirePermission('travel.reporting.read')
  report(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(reports)) { view }: z.output<typeof reports>,
    @Query(reportPipe) input: z.output<typeof ticketReportQuerySchema>,
  ) {
    return this.service.report(ctx, view, null, input);
  }

  @Post('cash-customers/phone')
  @HttpCode(200)
  @RequirePermission('travel.master.read')
  @ApiOperation({ summary: 'Find active walk-in customers by their full phone number' })
  findByPhone(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(cashCustomerPhoneLookupSchema))
    input: z.output<typeof cashCustomerPhoneLookupSchema>,
  ) {
    return this.service.findCashCustomers(ctx, input.phone, true);
  }

  @Post('cash-customers/search')
  @HttpCode(200)
  @RequirePermission('travel.reporting.read')
  @ApiOperation({ summary: 'Find cash customer profiles by name or phone number' })
  findCashCustomers(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(cashCustomerSearchSchema))
    input: z.output<typeof cashCustomerSearchSchema>,
  ) {
    return this.service.findCashCustomers(ctx, input.search, false);
  }

  @Get('cash-customers/:id')
  @RequirePermission('travel.reporting.read')
  @ApiOperation({
    summary: 'Read a cash customer profile and paginated ticket and receipt history',
  })
  cashCustomerProfile(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: z.output<typeof ticketIdSchema>,
    @Query(new ZodValidationPipe(cashCustomerProfileQuerySchema))
    query: z.output<typeof cashCustomerProfileQuerySchema>,
  ) {
    return this.service.cashCustomerProfile(ctx, id, query.cursor);
  }

  @Get('cash-customers')
  @RequirePermission('travel.reporting.read')
  @ApiOperation({
    summary: 'Read posted direct customer receipts and balances as of a reporting date',
  })
  cashCustomers(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(cashCustomerQuerySchema)) query: CashCustomerQuery,
  ) {
    return this.service.cashCustomers(ctx, query);
  }

  @Get('report-defaults')
  @RequirePermission('accounting.configuration.read')
  @ApiOperation({ summary: 'Read the effective approved ticket cost and income account setup' })
  reportDefaults(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.reportDefaults(ctx);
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
