import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  accountLedgerQuerySchema,
  financialStatementsQuerySchema,
  journalPathSchema,
  ledgerDateRangeSchema,
  ledgerManagementQuerySchema,
  postedJournalSearchSchema,
  trialBalanceQuerySchema,
  type AccountLedgerQuery,
  type FinancialStatementsQuery,
  type LedgerDateRange,
  type LedgerManagementQuery,
  type TrialBalanceQuery,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../../common/pipes/zod-validation.pipe';
import { RequireMinScope, RequirePermission } from '../../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../../core/tenancy/authenticated-context';
import { GeneralLedgerService } from '../application/general-ledger.service';

@ApiTags('Accounting — General Ledger')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'accounting/ledger', version: '1' })
export class GeneralLedgerController {
  constructor(private readonly service: GeneralLedgerService) {}

  @Get('journals')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'List committed journals in the inclusive accounting-date interval' })
  journals(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(ledgerDateRangeSchema)) query: LedgerDateRange,
  ) {
    return this.service.journals(ctx, query);
  }

  @Get('journals/search')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Find committed journals by journal number or exact ID' })
  searchJournals(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(postedJournalSearchSchema)) query: { search: string },
  ) {
    return this.service.searchJournals(ctx, query.search);
  }

  @Get('journals/:id')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({
    summary: 'Read a committed journal with original transaction and historical FX evidence',
  })
  journal(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(new ZodValidationPipe(journalPathSchema)) { id }: { id: string },
  ) {
    return this.service.journal(ctx, id);
  }

  @Get('account')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({
    summary: 'Read an account ledger with exact opening, running and closing balances',
  })
  account(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(accountLedgerQuerySchema)) query: AccountLedgerQuery,
  ) {
    return this.service.accountLedger(ctx, query);
  }

  @Get('trial-balance')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Read the complete company base-currency trial balance' })
  trialBalance(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(trialBalanceQuerySchema)) query: TrialBalanceQuery,
  ) {
    return this.service.trialBalance(ctx, query);
  }

  @Get('management')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({
    summary: 'Read company balance sheet, profit and loss, cash book or receipts and payments',
  })
  management(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(ledgerManagementQuerySchema)) query: LedgerManagementQuery,
  ) {
    return this.service.management(ctx, query);
  }

  @Get('financial-statements')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({
    summary: 'Read comparative financial position and cash flows from one posted-ledger snapshot',
  })
  financialStatements(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(financialStatementsQuerySchema)) query: FinancialStatementsQuery,
  ) {
    return this.service.financialStatements(ctx, query);
  }
}
