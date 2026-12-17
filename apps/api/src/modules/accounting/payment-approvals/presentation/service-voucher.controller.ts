import { Body, Controller, Get, Post, HttpCode, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  servicePath,
  serviceQuerySchema,
  serviceInvoiceSchema,
  serviceTemplateSchema,
  serviceActivitySchema,
  type ServiceQuery,
  type ServiceTemplateInput,
  type ServiceInvoiceInput,
  type ServiceActivity,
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
import { PaymentApprovalService } from '../application/payment-approval.service';
@ApiTags('Accounting — Service invoices')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: servicePath, version: '1' })
export class ServiceVoucherController {
  constructor(private readonly approvals: PaymentApprovalService) {}
  @Get()
  @RequirePermission('accounting.ledger.read')
  @ApiOperation({
    summary: 'List service templates, dated register, detail or posted balances for the company',
  })
  read(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(serviceQuerySchema)) input: ServiceQuery,
  ) {
    return this.approvals.services(ctx, { action: 'read', input });
  }
  @Post('template')
  @HttpCode(200)
  @RequirePermission('accounting.posting_config.manage')
  @RequireMfa()
  @ApiOperation({ summary: 'Publish an immutable service template version' })
  template(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(serviceTemplateSchema)) input: ServiceTemplateInput,
  ) {
    return this.approvals.services(ctx, { action: 'template', input });
  }
  @Post('invoice')
  @HttpCode(200)
  @RequirePermission('accounting.journal.create')
  @RequireMfa()
  @ApiOperation({ summary: 'Save a service invoice or submit it for independent approval' })
  invoice(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(serviceInvoiceSchema)) input: ServiceInvoiceInput,
  ) {
    return this.approvals.services(ctx, { action: 'invoice', input });
  }
  @Post('activity')
  @HttpCode(200)
  @RequirePermission('accounting.journal.create')
  @RequireMfa()
  @ApiOperation({ summary: 'Route a service settlement or credit for approval' })
  activity(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(serviceActivitySchema)) input: ServiceActivity,
  ) {
    return this.approvals.services(ctx, { action: 'activity', input });
  }
}
