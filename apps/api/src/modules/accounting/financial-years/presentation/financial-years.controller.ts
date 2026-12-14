import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CreateFinancialYearRequestSchema,
  UpdateFinancialYearRequestSchema,
  GenerateAccountingPeriodsRequestSchema,
  TransitionFinancialYearStatusRequestSchema,
  UuidParamSchema,
  type AccountingPeriodDto,
  type CreateFinancialYearRequest,
  type UpdateFinancialYearRequest,
  type FinancialYearDto,
  type GenerateAccountingPeriodsRequest,
  type TransitionFinancialYearStatusRequest,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../../common/pipes/zod-validation.pipe';
import {
  CheckMfaInUseCase,
  RequireMfa,
  RequireMinScope,
  RequirePermission,
} from '../../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../../core/tenancy/authenticated-context';
import { AccountingPeriodsService } from '../../accounting-periods/application/accounting-periods.service';
import { FinancialYearsService } from '../application/financial-years.service';

@ApiTags('Accounting — Financial Years & Periods')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'accounting/financial-years', version: '1' })
export class FinancialYearsController {
  constructor(
    private readonly yearsService: FinancialYearsService,
    private readonly periodsService: AccountingPeriodsService,
  ) {}

  @Get()
  @RequirePermission('accounting.financial_year.read')
  @ApiOperation({ summary: 'List company financial years ordered by start date' })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly FinancialYearDto[] }> {
    return this.yearsService.list(ctx);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('accounting.financial_year.manage')
  @RequireMinScope('company')
  @CheckMfaInUseCase()
  @ApiOperation({
    summary: 'Create a non-overlapping company fiscal-year draft',
  })
  async create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(CreateFinancialYearRequestSchema))
    body: CreateFinancialYearRequest,
  ): Promise<FinancialYearDto> {
    return this.yearsService.create(ctx, body);
  }

  @Patch(':id')
  @RequirePermission('accounting.financial_year.manage')
  @RequireMinScope('company')
  @CheckMfaInUseCase()
  @ApiOperation({ summary: 'Update fiscal-year details and the calendar of an unused draft' })
  async update(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UpdateFinancialYearRequestSchema)) body: UpdateFinancialYearRequest,
  ): Promise<FinancialYearDto> {
    return this.yearsService.update(ctx, id, body);
  }

  @Patch(':id/status')
  @RequirePermission('accounting.financial_year.manage')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary: 'Transition financial year status (closing workflow enforced separately)',
  })
  async transitionStatus(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(TransitionFinancialYearStatusRequestSchema))
    body: TransitionFinancialYearStatusRequest,
  ): Promise<FinancialYearDto> {
    return this.yearsService.transitionStatus(ctx, id, body);
  }

  @Get(':id/periods')
  @RequirePermission('accounting.period.read')
  @ApiOperation({ summary: 'List accounting periods belonging to a company financial year' })
  async listPeriods(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
  ): Promise<{ items: readonly AccountingPeriodDto[] }> {
    return this.periodsService.listForYear(ctx, id);
  }

  @Post(':id/generate-periods')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('accounting.period.manage')
  @RequireMinScope('company')
  @CheckMfaInUseCase()
  @ApiOperation({
    summary:
      'Idempotently generate gapless monthly accounting periods for a financial year (MFA AAL2)',
  })
  async generatePeriods(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(GenerateAccountingPeriodsRequestSchema))
    body: GenerateAccountingPeriodsRequest,
  ): Promise<{ readonly generated: boolean; readonly items: readonly AccountingPeriodDto[] }> {
    return this.periodsService.generateForYear(ctx, id, body);
  }
}
