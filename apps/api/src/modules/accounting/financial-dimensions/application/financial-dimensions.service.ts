import { Inject, Injectable } from '@nestjs/common';
import type {
  CreateFinancialDimensionRequest,
  FinancialDimensionDto,
  FinancialDimensionListQuery,
  OffsetPaginatedResult,
  UpdateFinancialDimensionRequest,
} from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../../core/tenancy/authenticated-context';
import { assertCompanyAccountingAccess } from '../../shared/application/company-scope.guard';
import {
  FINANCIAL_DIMENSIONS_REPOSITORY,
  type FinancialDimensionsRepositoryPort,
} from './financial-dimensions.port';

@Injectable()
export class FinancialDimensionsService {
  constructor(
    @Inject(FINANCIAL_DIMENSIONS_REPOSITORY)
    private readonly repo: FinancialDimensionsRepositoryPort,
  ) {}

  async list(
    ctx: AuthenticatedRequestContext,
    query: FinancialDimensionListQuery,
  ): Promise<OffsetPaginatedResult<FinancialDimensionDto>> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.configuration.read',
      allowBranchRead: true,
    });
    return this.repo.listDimensions(scope, query);
  }

  async create(
    ctx: AuthenticatedRequestContext,
    input: CreateFinancialDimensionRequest,
  ): Promise<FinancialDimensionDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.dimension.manage',
    });
    return this.repo.createDimension(scope, input);
  }

  async update(
    ctx: AuthenticatedRequestContext,
    dimensionId: string,
    input: UpdateFinancialDimensionRequest,
  ): Promise<FinancialDimensionDto> {
    const scope = assertCompanyAccountingAccess(ctx, {
      requiredPermission: 'accounting.dimension.manage',
    });
    return this.repo.updateDimension(scope, dimensionId, input);
  }
}
