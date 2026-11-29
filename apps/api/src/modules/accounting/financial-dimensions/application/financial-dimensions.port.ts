import type {
  CreateFinancialDimensionRequest,
  FinancialDimensionDto,
  FinancialDimensionListQuery,
  OffsetPaginatedResult,
  UpdateFinancialDimensionRequest,
} from '@erp/contracts';
import type { ResolvedCompanyAccountingContext } from '../../shared/application/company-scope.guard';

export const FINANCIAL_DIMENSIONS_REPOSITORY = Symbol('FINANCIAL_DIMENSIONS_REPOSITORY');

export interface FinancialDimensionsRepositoryPort {
  listDimensions(
    ctx: ResolvedCompanyAccountingContext,
    query: FinancialDimensionListQuery,
  ): Promise<OffsetPaginatedResult<FinancialDimensionDto>>;
  createDimension(
    ctx: ResolvedCompanyAccountingContext,
    input: CreateFinancialDimensionRequest,
  ): Promise<FinancialDimensionDto>;
  updateDimension(
    ctx: ResolvedCompanyAccountingContext,
    dimensionId: string,
    input: UpdateFinancialDimensionRequest,
  ): Promise<FinancialDimensionDto>;
}
