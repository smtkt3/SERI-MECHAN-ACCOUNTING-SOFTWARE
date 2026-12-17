import { Body, Controller, Get, Headers, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  paymentApprovalDecisionSchema,
  paymentApprovalIdSchema,
  paymentApprovalMailFinishSchema,
  paymentApprovalSaveSchema,
  type PaymentApprovalDecision,
  type PaymentApprovalSave,
  paymentApprovalInvoiceSchema,
  type PaymentApprovalInvoice,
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
import { PaymentApprovalService } from '../application/payment-approval.service';

const idPipe = new ZodValidationPipe(paymentApprovalIdSchema);

@ApiTags('Accounting — Payment approvals')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'accounting/payment-approvals', version: '1' })
export class PaymentApprovalController {
  constructor(private readonly approvals: PaymentApprovalService) {}

  @Get('settings')
  @RequirePermission('accounting.configuration.read')
  @ApiOperation({ summary: 'Read approval routing rules and eligible company staff' })
  settings(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.approvals.settings(ctx);
  }

  @Post('settings')
  @HttpCode(200)
  @RequirePermission('accounting.posting_config.manage')
  @RequireMfa()
  @ApiOperation({ summary: 'Publish a version of the company payment approval routing rules' })
  saveSettings(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(paymentApprovalSaveSchema)) input: PaymentApprovalSave,
  ) {
    return this.approvals.settings(ctx, input);
  }

  @Get()
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Read the current staff member’s company approval inbox' })
  inbox(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.approvals.inbox(ctx, null);
  }

  @Post('invoices')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({ summary: 'Save and route a commercial invoice using existing approved accounts' })
  submitInvoice(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(paymentApprovalInvoiceSchema)) input: PaymentApprovalInvoice,
  ) {
    return this.approvals.submitInvoice(ctx, input);
  }

  @Get(':id')
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({ summary: 'Review a scoped payment and its original ledger effect' })
  detail(@CurrentAuth() ctx: AuthenticatedRequestContext, @Param(idPipe) { id }: { id: string }) {
    return this.approvals.inbox(ctx, id);
  }

  @Post(':id/decision')
  @HttpCode(200)
  @RequirePermission('accounting.ledger.read')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Decide an exact request revision and execute through the existing ledger gateway after final approval',
  })
  decide(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param(idPipe) { id }: { id: string },
    @Body(new ZodValidationPipe(paymentApprovalDecisionSchema)) input: PaymentApprovalDecision,
  ) {
    return this.approvals.decide(ctx, id, input);
  }

  @Post('worker/claim')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({ summary: 'Lease a company approval email to the configured worker' })
  claim(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Headers('x-calendar-worker-token') token: string | undefined,
  ) {
    return this.approvals.mail(ctx, token, 'claim');
  }

  @Post('worker/finish')
  @HttpCode(200)
  @RequirePermission('travel.ticketing.draft')
  @ApiOperation({ summary: 'Acknowledge a company approval email lease' })
  finish(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Headers('x-calendar-worker-token') token: string | undefined,
    @Body(new ZodValidationPipe(paymentApprovalMailFinishSchema))
    input: z.output<typeof paymentApprovalMailFinishSchema>,
  ) {
    return this.approvals.mail(ctx, token, 'finish', input);
  }
}
