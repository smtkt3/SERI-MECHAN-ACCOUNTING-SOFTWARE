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
  CreateCompanyRequestSchema,
  DeactivateEntityRequestSchema,
  OrganisationListQuerySchema,
  UpdateCompanyRequestSchema,
  UuidParamSchema,
  type CompanyDto,
  type CreateCompanyRequest,
  type DeactivateEntityRequest,
  type OffsetPaginatedResult,
  type OrganisationListQuery,
  type UpdateCompanyRequest,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  RequireMfa,
  RequireMinScope,
  RequirePermission,
} from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { OrganisationManagementService } from '../application/organisation-management.service';

@ApiTags('Workspace')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'workspace', version: '1' })
export class WorkspaceUsageController {
  constructor(private readonly orgService: OrganisationManagementService) {}
  @Get('usage')
  @RequirePermission('platform.company.update')
  @RequireMinScope('company')
  @ApiOperation({
    summary: 'Company administrator usage, reserved file bytes and estimated size of core records',
  })
  usage(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.orgService.usage(ctx);
  }
}

@ApiTags('Legal Companies')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'companies', version: '1' })
export class CompaniesController {
  constructor(private readonly orgService: OrganisationManagementService) {}

  @Get()
  @RequirePermission('platform.company.read')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'List legal companies within authorised tenant/company scope' })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(OrganisationListQuerySchema)) query: OrganisationListQuery,
  ): Promise<OffsetPaginatedResult<CompanyDto>> {
    return this.orgService.listCompanies(ctx, query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('platform.company.create')
  @RequireMinScope('tenant')
  @RequireMfa()
  @ApiOperation({ summary: 'Create a legal company inside the active tenant (Tenant Admin + MFA)' })
  async create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(CreateCompanyRequestSchema)) body: CreateCompanyRequest,
  ): Promise<CompanyDto> {
    return this.orgService.createCompany(ctx, body);
  }

  @Get(':id')
  @RequirePermission('platform.company.read')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'Retrieve a legal company by ID within authorised scope' })
  async getById(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
  ): Promise<CompanyDto> {
    return this.orgService.getCompanyById(ctx, id);
  }

  @Patch(':id')
  @RequirePermission('platform.company.update')
  @RequireMinScope('company')
  @ApiOperation({
    summary: 'Update legal company metadata with optimistic concurrency version check',
  })
  async update(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UpdateCompanyRequestSchema)) body: UpdateCompanyRequest,
  ): Promise<CompanyDto> {
    return this.orgService.updateCompany(ctx, id, body);
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('platform.company.deactivate')
  @RequireMinScope('tenant')
  @RequireMfa()
  @ApiOperation({
    summary: 'Deactivate a legal company through controlled lifecycle (never hard-deleted)',
  })
  async deactivate(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(DeactivateEntityRequestSchema)) body: DeactivateEntityRequest,
  ): Promise<CompanyDto> {
    return this.orgService.deactivateCompany(ctx, id, body);
  }
}
