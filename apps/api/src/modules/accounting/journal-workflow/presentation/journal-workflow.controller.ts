import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  contraAccountQuerySchema,
  receiveVoucherQuerySchema,
  createJournalDraftSchema,
  directVoucherSchema,
  createJournalReversalSchema,
  reviseJournalDraftSchema,
  reviseJournalReversalSchema,
  journalMutationSchema,
  journalApprovalSchema,
  journalReasonSchema,
  journalReconciliationSchema,
  journalPathSchema,
  journalReviewPathSchema,
  journalRevisionPathSchema,
  journalWorkflowListSchema,
} from '@erp/contracts';
import type { z } from 'zod';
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
import { JournalWorkflowService } from '../application/journal-workflow.service';

@ApiTags('Accounting — Journal Workflows')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'accounting/journal-workflows', version: '1' })
export class JournalWorkflowController {
  constructor(private readonly service: JournalWorkflowService) {}

  @Get('direct')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'List eligible confirmed voucher types for this operator and company' })
  directOptions(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.directOptions(ctx);
  }

  @Post('direct')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.journal.post')
  @RequireMfa()
  @ApiOperation({
    summary: 'Post a new confirmed voucher atomically or reconcile its original operation',
    description:
      'Supply operationId and either a journal draft or a commercial invoice. Set checkOnly to look up the same submission without creating a document.',
  })
  postConfirmed(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(directVoucherSchema)) input: z.output<typeof directVoucherSchema>,
  ) {
    return this.service.postConfirmed(ctx, input);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('accounting.journal.create')
  @ApiOperation({ summary: 'Create a manual journal draft or a balanced contra voucher draft' })
  create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(createJournalDraftSchema))
    input: z.output<typeof createJournalDraftSchema>,
  ) {
    return this.service.mutate(ctx, 'create', null, input);
  }

  @Get('contra-accounts')
  @RequirePermission('accounting.account.read')
  @ApiOperation({ summary: 'Search company cash and bank accounts eligible for contra vouchers' })
  contraAccounts(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(contraAccountQuerySchema))
    query: z.output<typeof contraAccountQuerySchema>,
  ) {
    return this.service.contraAccounts(ctx, query);
  }

  @Post('reversals')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('accounting.journal.create')
  @ApiOperation({ summary: 'Create a full-reversal draft for an original journal' })
  createReversal(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(createJournalReversalSchema))
    input: z.output<typeof createJournalReversalSchema>,
  ) {
    return this.service.mutate(ctx, 'create_reverse', null, input);
  }

  @Patch(':id/draft')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.journal.create')
  @ApiOperation({ summary: 'Save a new immutable revision of a manual journal draft' })
  revise(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalPathSchema)) { id }: { id: string },
    @Body(new ZodValidationPipe(reviseJournalDraftSchema))
    input: z.output<typeof reviseJournalDraftSchema>,
  ) {
    return this.service.mutate(ctx, 'revise', id, input);
  }

  @Patch(':id/reversal-draft')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.journal.create')
  @ApiOperation({ summary: 'Revise the date and reason of a full-reversal draft' })
  reviseReversal(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalPathSchema)) { id }: { id: string },
    @Body(new ZodValidationPipe(reviseJournalReversalSchema))
    input: z.output<typeof reviseJournalReversalSchema>,
  ) {
    return this.service.mutate(ctx, 'revise', id, input);
  }

  @Post(':id/review')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Resolve current journal effects and save a review snapshot' })
  review(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalPathSchema)) { id }: { id: string },
    @Body(new ZodValidationPipe(journalMutationSchema))
    input: z.output<typeof journalMutationSchema>,
  ) {
    return this.service.mutate(ctx, 'review', id, input);
  }

  @Post(':id/submit')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.journal.create')
  @ApiOperation({ summary: 'Validate and freeze the current revision for approval' })
  submit(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalPathSchema)) { id }: { id: string },
    @Body(new ZodValidationPipe(journalMutationSchema))
    input: z.output<typeof journalMutationSchema>,
  ) {
    return this.service.mutate(ctx, 'submit', id, input);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.journal.approve')
  @RequireMfa()
  @ApiOperation({ summary: 'Issue a receipt for the exact independently reviewed effect' })
  approve(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalPathSchema)) { id }: { id: string },
    @Body(new ZodValidationPipe(journalApprovalSchema))
    input: z.output<typeof journalApprovalSchema>,
  ) {
    return this.service.mutate(ctx, 'approve', id, input);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.journal.approve')
  @RequireMfa()
  @ApiOperation({ summary: 'Record independent rejection of the submitted revision' })
  reject(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalPathSchema)) { id }: { id: string },
    @Body(new ZodValidationPipe(journalReasonSchema)) input: z.output<typeof journalReasonSchema>,
  ) {
    return this.service.mutate(ctx, 'reject', id, input);
  }

  @Post(':id/withdraw')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Withdraw a submission or revoke an unused approval' })
  withdraw(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalPathSchema)) { id }: { id: string },
    @Body(new ZodValidationPipe(journalReasonSchema)) input: z.output<typeof journalReasonSchema>,
  ) {
    return this.service.mutate(ctx, 'withdraw', id, input);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Cancel an unposted workflow and record the reason' })
  cancel(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalPathSchema)) { id }: { id: string },
    @Body(new ZodValidationPipe(journalReasonSchema)) input: z.output<typeof journalReasonSchema>,
  ) {
    return this.service.mutate(ctx, 'cancel', id, input);
  }

  @Post(':id/post')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.journal.post')
  @RequireMfa()
  @ApiOperation({ summary: 'Execute an approved journal through the central engine' })
  postJournal(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalPathSchema)) { id }: { id: string },
    @Body(new ZodValidationPipe(journalMutationSchema))
    input: z.output<typeof journalMutationSchema>,
  ) {
    return this.service.post(ctx, id, input);
  }

  @Post(':id/reconcile')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.journal.post')
  @RequireMfa()
  @ApiOperation({ summary: 'Reconcile a journal against the authoritative ledger' })
  reconcile(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalPathSchema)) { id }: { id: string },
    @Body(new ZodValidationPipe(journalReconciliationSchema))
    input: z.output<typeof journalReconciliationSchema>,
  ) {
    return this.service.reconcile(ctx, id, input.operationId);
  }

  @Get()
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({
    summary: 'List drafts, reversal requests and workflow states in the legal company',
  })
  list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(journalWorkflowListSchema))
    query: z.output<typeof journalWorkflowListSchema>,
  ) {
    return this.service.list(ctx, query);
  }

  @Get('receive-register')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'List and filter company Receive Vouchers' })
  receiveRegister(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(receiveVoucherQuerySchema))
    query: z.output<typeof receiveVoucherQuerySchema>,
  ) {
    return this.service.receiveRegister(ctx, query);
  }

  @Get('receive-options')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({
    summary: 'Find scoped receipt accounts, preparers and splitAllowed for multi-account receipts',
  })
  receiveOptions(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.receiveOptions(ctx);
  }

  @Get(':id')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Read the journal workflow and current immutable revision' })
  detail(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalPathSchema)) { id }: { id: string },
  ) {
    return this.service.detail(ctx, id);
  }

  @Get(':id/history')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Read immutable journal workflow action history' })
  history(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalPathSchema)) { id }: { id: string },
    @Query(new ZodValidationPipe(journalWorkflowListSchema))
    query: z.output<typeof journalWorkflowListSchema>,
  ) {
    return this.service.history(ctx, id, query);
  }

  @Get(':id/approval-context')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({
    summary: 'Read workflow provenance and eligible executor choices for the independent checker',
  })
  approvalContext(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalPathSchema)) { id }: { id: string },
  ) {
    return this.service.approvalContext(ctx, id);
  }

  @Get(':id/revisions/:revision')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Read an exact historical revision of a manual or reversal draft' })
  revision(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalRevisionPathSchema))
    path: z.output<typeof journalRevisionPathSchema>,
  ) {
    return this.service.revision(ctx, path.id, path.revision);
  }

  @Get(':id/reviews/:reviewId')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Read the persisted review and resolved journal effects' })
  getReview(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalReviewPathSchema))
    path: z.output<typeof journalReviewPathSchema>,
  ) {
    return this.service.review(ctx, path.id, path.reviewId);
  }
}
