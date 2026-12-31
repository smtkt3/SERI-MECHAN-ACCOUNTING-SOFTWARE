import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  chequeRegisterQuerySchema,
  recordChequeSchema,
  type ChequeRegisterQuery,
  type RecordCheque,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../../common/pipes/zod-validation.pipe';
import { RequireMinScope, RequirePermission } from '../../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../../core/tenancy/authenticated-context';
import { ChequeService } from '../application/cheque.service';

@ApiTags('Banking & Cash — Cheques')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'finance/cheques', version: '1' })
export class ChequeController {
  constructor(private readonly service: ChequeService) {}

  @Post('search')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({
    summary: 'Search the company cheque register or find received cheques for deposit',
  })
  search(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(chequeRegisterQuerySchema)) input: ChequeRegisterQuery,
  ) {
    return this.service.register(ctx, input);
  }

  @Post()
  @RequirePermission('accounting.journal.create')
  @ApiOperation({
    summary: 'Record a cheque, deposit, clearance, bounce or cancellation with audit evidence',
  })
  record(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(recordChequeSchema)) input: RecordCheque,
  ) {
    return this.service.record(ctx, input);
  }
}
