import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApproveExchangeRateRequestSchema,
  CreateExchangeRateRequestSchema,
  CreateReceiptExchangeRateRequestSchema,
  ExchangeRateConvertQuerySchema,
  ExchangeRateListQuerySchema,
  ReceiptExchangeRateListQuerySchema,
  UuidParamSchema,
  type ApproveExchangeRateRequest,
  type CreateExchangeRateRequest,
  type ExchangeRateConvertQuery,
  type ExchangeRateDto,
  type ExchangeRateListQuery,
  type OffsetPaginatedResult,
  type CreateReceiptExchangeRateRequest,
  type ReceiptExchangeRateDto,
  type ReceiptExchangeRateListQuery,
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
import type { ExchangeRateConversionResultDto } from '../application/exchange-rate.port';
import { ExchangeRatesService } from '../application/exchange-rates.service';

@ApiTags('Accounting — Historical Exchange Rates')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'accounting/exchange-rates', version: '1' })
export class ExchangeRatesController {
  constructor(private readonly service: ExchangeRatesService) {}

  @Get()
  @RequirePermission('accounting.currency.read')
  @ApiOperation({ summary: 'List company historical foreign exchange rates' })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(ExchangeRateListQuerySchema)) query: ExchangeRateListQuery,
  ): Promise<OffsetPaginatedResult<ExchangeRateDto>> {
    return this.service.list(ctx, query);
  }

  @Get('receipt')
  @RequirePermission('accounting.currency.read')
  @ApiOperation({ summary: 'List effective-dated ticket receipt conversion rates' })
  async listReceiptRates(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(ReceiptExchangeRateListQuerySchema))
    query: ReceiptExchangeRateListQuery,
  ): Promise<OffsetPaginatedResult<ReceiptExchangeRateDto>> {
    return this.service.listReceiptRates(ctx, query);
  }

  @Post('receipt')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('accounting.exchange_rate.manage')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'Save a ticket receipt conversion rate effective from the given date' })
  async saveReceiptRate(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(CreateReceiptExchangeRateRequestSchema))
    input: CreateReceiptExchangeRateRequest,
  ): Promise<ReceiptExchangeRateDto> {
    return this.service.saveReceiptRate(ctx, input);
  }

  @Get('convert')
  @RequirePermission('accounting.currency.read')
  @ApiOperation({
    summary:
      'Exact Decimal.js currency conversion preview using approved historical rates (no revaluation posting)',
  })
  async convertPreview(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(ExchangeRateConvertQuerySchema)) query: ExchangeRateConvertQuery,
  ): Promise<ExchangeRateConversionResultDto> {
    return this.service.convertPreview(ctx, query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('accounting.exchange_rate.manage')
  @RequireMinScope('company')
  @ApiOperation({
    summary:
      'Enter a draft exchange rate and optionally enable missing reporting currencies atomically',
  })
  async create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(CreateExchangeRateRequestSchema)) body: CreateExchangeRateRequest,
  ): Promise<ExchangeRateDto> {
    return this.service.create(ctx, body);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('accounting.exchange_rate.approve')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Independently approve and lock a historical exchange rate (SoD maker != approver + MFA AAL2)',
  })
  async approve(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(ApproveExchangeRateRequestSchema)) body: ApproveExchangeRateRequest,
  ): Promise<ExchangeRateDto> {
    return this.service.approve(ctx, id, body);
  }
}
