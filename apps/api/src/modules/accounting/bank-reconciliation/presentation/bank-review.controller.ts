import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ledgerDateRangeSchema,
  BankReviewQuerySchema,
  SaveBankReviewSchema,
  UuidParamSchema,
  type AccountLedgerQuery,
  type SaveBankReview,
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
import { BankReviewService } from '../application/bank-review.service';

@ApiTags('Accounting — Bank reconciliation')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'accounting/bank-reconciliations', version: '1' })
export class BankReviewController {
  constructor(private readonly bank: BankReviewService) {}

  @Get(':id/ledger')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Read posted ledger entries for an eligible company bank account' })
  ledger(
    @CurrentAuth() auth: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) account: string,
    @Query(new ZodValidationPipe(ledgerDateRangeSchema))
    query: Omit<AccountLedgerQuery, 'accountId'>,
  ) {
    return this.bank.ledger(auth, account, query);
  }

  @Get(':id')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Read saved bank matches and optional statement balance evidence' })
  read(
    @CurrentAuth() auth: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) account: string,
    @Query(new ZodValidationPipe(BankReviewQuerySchema)) query: { statementHash: string },
  ) {
    return this.bank.read(auth, account, query.statementHash);
  }

  @Post(':id')
  @RequirePermission('accounting.configuration.manage')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Save immutable matches and optional statement controls against current posted entries',
  })
  save(
    @CurrentAuth() auth: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) account: string,
    @Body(new ZodValidationPipe(SaveBankReviewSchema)) review: SaveBankReview,
  ) {
    return this.bank.save(auth, account, review);
  }
}
