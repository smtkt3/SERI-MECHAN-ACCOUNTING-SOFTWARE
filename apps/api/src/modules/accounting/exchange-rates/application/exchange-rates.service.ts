import { Inject, Injectable } from '@nestjs/common';
import type {
  ApproveExchangeRateRequest,
  CreateExchangeRateRequest,
  ExchangeRateConvertQuery,
  ExchangeRateDto,
  ExchangeRateListQuery,
  OffsetPaginatedResult,
  CreateReceiptExchangeRateRequest,
  ReceiptExchangeRateDto,
  ReceiptExchangeRateListQuery,
} from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { assertCompanyAccountingAccess } from '../../shared/application/company-scope.guard';
import {
  EXCHANGE_RATE_REPOSITORY,
  type ExchangeRateConversionResultDto,
  type ExchangeRateRepositoryPort,
} from './exchange-rate.port';

@Injectable()
export class ExchangeRatesService {
  constructor(
    @Inject(EXCHANGE_RATE_REPOSITORY)
    private readonly repo: ExchangeRateRepositoryPort,
  ) {}

  async list(
    ctx: AuthenticatedRequestContext,
    query: ExchangeRateListQuery,
  ): Promise<OffsetPaginatedResult<ExchangeRateDto>> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.currency.read',
      allowBranchRead: true,
    });
    return this.repo.listRates(scope, query);
  }

  async listReceiptRates(
    ctx: AuthenticatedRequestContext,
    query: ReceiptExchangeRateListQuery,
  ): Promise<OffsetPaginatedResult<ReceiptExchangeRateDto>> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.currency.read',
      allowBranchRead: true,
    });
    return this.repo.listReceiptRates(scope, query);
  }

  async saveReceiptRate(
    ctx: AuthenticatedRequestContext,
    input: CreateReceiptExchangeRateRequest,
  ): Promise<ReceiptExchangeRateDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.exchange_rate.manage',
    });
    return this.repo.saveReceiptRate(scope, input);
  }

  async create(
    ctx: AuthenticatedRequestContext,
    input: CreateExchangeRateRequest,
  ): Promise<ExchangeRateDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.exchange_rate.manage',
    });
    if (input.enableReportingCurrencies) {
      assertCompanyAccountingAccess(ctx, {
        requiredPermission: 'accounting.currency.manage',
        requireMfa: true,
      });
    }
    return this.repo.createRate(scope, input);
  }

  async approve(
    ctx: AuthenticatedRequestContext,
    rateId: string,
    input: ApproveExchangeRateRequest,
  ): Promise<ExchangeRateDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.exchange_rate.approve',
      requireMfa: true,
    });
    return this.repo.approveRate(scope, rateId, input);
  }

  async convertPreview(
    ctx: AuthenticatedRequestContext,
    query: ExchangeRateConvertQuery,
  ): Promise<ExchangeRateConversionResultDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.currency.read',
      allowBranchRead: true,
    });
    return this.repo.convertPreview(scope, query);
  }
}
