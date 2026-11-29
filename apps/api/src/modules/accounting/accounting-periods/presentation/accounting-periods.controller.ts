import { Body, Controller, Param, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  TransitionAccountingPeriodStatusRequestSchema,
  UuidParamSchema,
  type AccountingPeriodDto,
  type TransitionAccountingPeriodStatusRequest,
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
import { AccountingPeriodsService } from '../application/accounting-periods.service';

@ApiTags('Accounting — Accounting Periods')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'accounting/periods', version: '1' })
export class AccountingPeriodsController {
  constructor(private readonly periodsService: AccountingPeriodsService) {}

  @Patch(':id/status')
  @RequirePermission('accounting.period.manage')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Transition accounting period status (draft->open, open->soft/hard lock, or SoD-governed reopen; MFA AAL2)',
  })
  async transitionStatus(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(TransitionAccountingPeriodStatusRequestSchema))
    body: TransitionAccountingPeriodStatusRequest,
  ): Promise<AccountingPeriodDto> {
    return this.periodsService.transitionStatus(ctx, id, body);
  }
}
