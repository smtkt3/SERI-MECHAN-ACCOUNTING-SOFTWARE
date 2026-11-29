import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ConfigureCompanyCurrencyRequestSchema,
  type CompanyCurrencyDto,
  type ConfigureCompanyCurrencyRequest,
  type CurrencyCatalogDto,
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
import { CurrenciesService } from '../application/currencies.service';

@ApiTags('Accounting — Currencies')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'accounting/currencies', version: '1' })
export class CurrenciesController {
  constructor(private readonly service: CurrenciesService) {}

  @Get('catalog')
  @RequirePermission('accounting.currency.read')
  @ApiOperation({ summary: 'List read-only ISO 4217 global currency master registry' })
  async listCatalog(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly CurrencyCatalogDto[] }> {
    return this.service.listCatalog(ctx);
  }

  @Get()
  @RequirePermission('accounting.currency.read')
  @ApiOperation({ summary: 'List enabled currencies configured for this legal company' })
  async listCompanyCurrencies(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly CompanyCurrencyDto[] }> {
    return this.service.listCompanyCurrencies(ctx);
  }

  @Put()
  @RequirePermission('accounting.currency.manage')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Enable or update a supported transaction/settlement/reporting currency for this company (MFA AAL2)',
  })
  async configureCompanyCurrency(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(ConfigureCompanyCurrencyRequestSchema))
    body: ConfigureCompanyCurrencyRequest,
  ): Promise<CompanyCurrencyDto> {
    return this.service.configureCompanyCurrency(ctx, body);
  }
}
