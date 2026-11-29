import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CreateFinancialDimensionRequestSchema,
  FinancialDimensionListQuerySchema,
  UpdateFinancialDimensionRequestSchema,
  UuidParamSchema,
  type CreateFinancialDimensionRequest,
  type FinancialDimensionDto,
  type FinancialDimensionListQuery,
  type OffsetPaginatedResult,
  type UpdateFinancialDimensionRequest,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../../common/pipes/zod-validation.pipe';
import { RequireMinScope, RequirePermission } from '../../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../../core/tenancy/authenticated-context';
import { FinancialDimensionsService } from '../application/financial-dimensions.service';

@ApiTags('Accounting — Financial Dimensions')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'accounting/dimensions', version: '1' })
export class FinancialDimensionsController {
  constructor(private readonly service: FinancialDimensionsService) {}

  @Get()
  @RequirePermission('accounting.configuration.read')
  @ApiOperation({
    summary:
      'List company analytical financial dimensions (reuses platform branches/departments for org dimensions)',
  })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(FinancialDimensionListQuerySchema))
    query: FinancialDimensionListQuery,
  ): Promise<OffsetPaginatedResult<FinancialDimensionDto>> {
    return this.service.list(ctx, query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('accounting.dimension.manage')
  @RequireMinScope('company')
  @ApiOperation({
    summary:
      'Create a company-scoped analytical dimension (cost/profit centre, sales channel, line, project)',
  })
  async create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(CreateFinancialDimensionRequestSchema))
    body: CreateFinancialDimensionRequest,
  ): Promise<FinancialDimensionDto> {
    return this.service.create(ctx, body);
  }

  @Patch(':id')
  @RequirePermission('accounting.dimension.manage')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'Update a company-scoped financial dimension' })
  async update(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UpdateFinancialDimensionRequestSchema))
    body: UpdateFinancialDimensionRequest,
  ): Promise<FinancialDimensionDto> {
    return this.service.update(ctx, id, body);
  }
}
