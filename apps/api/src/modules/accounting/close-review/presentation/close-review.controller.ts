import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CloseReviewApprovalSchema,
  CloseReviewDraftSchema,
  UuidParamSchema,
  type CloseReviewApproval,
  type CloseReviewDraft,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../../common/pipes/zod-validation.pipe';
import {
  CheckMfaInUseCase,
  RequireMfa,
  RequireMinScope,
  RequirePermission,
} from '../../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../../core/tenancy/authenticated-context';
import { CloseReviewService } from '../application/close-review.service';

@ApiTags('Accounting — Close review')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'accounting/close-reviews', version: '1' })
export class CloseReviewController {
  constructor(private readonly service: CloseReviewService) {}

  @Get(':id')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({
    summary: 'Read the latest recorded review for an ordinary company accounting period',
  })
  read(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
  ) {
    return this.service.read(ctx, id);
  }

  @Post(':id')
  @RequirePermission('accounting.period.manage')
  @CheckMfaInUseCase()
  @ApiOperation({
    summary: 'Save a review revision bound to the supplied ledger and period versions',
  })
  save(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(CloseReviewDraftSchema)) body: CloseReviewDraft,
  ) {
    return this.service.save(ctx, id, body);
  }

  @Post(':id/approve')
  @RequirePermission('accounting.period.lock')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Independently attest to the reviewed ledger and period without changing the accounting period status',
  })
  approve(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(CloseReviewApprovalSchema)) body: CloseReviewApproval,
  ) {
    return this.service.approve(ctx, id, body);
  }
}
