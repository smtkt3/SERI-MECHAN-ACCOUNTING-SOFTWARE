import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  expenseCommandSchema,
  expenseFileSchema,
  type ExpenseCommand,
  type ExpenseFile,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { RequireMinScope, RequirePermission } from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { ExpenseService } from '../application/expense.service';

@ApiTags('Regular expenses')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'business/expenses', version: '1' })
export class ExpenseController {
  constructor(private readonly service: ExpenseService) {}
  @Get()
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Company schedules, bills, voucher settlements and payment options' })
  list(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.run(ctx, { action: 'list' });
  }
  @Post()
  @HttpCode(200)
  @RequirePermission('accounting.journal.create')
  @ApiOperation({ summary: 'Schedule or adjust an expense without posting a journal' })
  write(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(expenseCommandSchema)) input: ExpenseCommand,
  ) {
    return this.service.run(ctx, input);
  }
  @Post('file')
  @HttpCode(200)
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Attach private supporting evidence or request a short-lived download' })
  file(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(expenseFileSchema)) input: ExpenseFile,
  ) {
    return this.service.run(ctx, input);
  }
}
