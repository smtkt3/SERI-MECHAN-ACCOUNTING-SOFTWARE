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
  CreateDepartmentRequestSchema,
  DeactivateEntityRequestSchema,
  OrganisationListQuerySchema,
  UpdateDepartmentRequestSchema,
  UuidParamSchema,
  type CreateDepartmentRequest,
  type DeactivateEntityRequest,
  type DepartmentDto,
  type OffsetPaginatedResult,
  type OrganisationListQuery,
  type UpdateDepartmentRequest,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { RequireMinScope, RequirePermission } from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { OrganisationManagementService } from '../application/organisation-management.service';

@ApiTags('Departments')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'departments', version: '1' })
export class DepartmentsController {
  constructor(private readonly orgService: OrganisationManagementService) {}

  @Get()
  @RequirePermission('platform.department.read')
  @RequireMinScope('branch')
  @ApiOperation({ summary: 'List departments within authorised company/branch scope' })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(OrganisationListQuerySchema)) query: OrganisationListQuery,
  ): Promise<OffsetPaginatedResult<DepartmentDto>> {
    return this.orgService.listDepartments(ctx, query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('platform.department.manage')
  @RequireMinScope('company')
  @ApiOperation({
    summary: 'Create a department within an authorised legal company (optional branch)',
  })
  async create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(CreateDepartmentRequestSchema)) body: CreateDepartmentRequest,
  ): Promise<DepartmentDto> {
    return this.orgService.createDepartment(ctx, body);
  }

  @Patch(':id')
  @RequirePermission('platform.department.manage')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'Update a department with optimistic concurrency version check' })
  async update(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UpdateDepartmentRequestSchema)) body: UpdateDepartmentRequest,
  ): Promise<DepartmentDto> {
    return this.orgService.updateDepartment(ctx, id, body);
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('platform.department.manage')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'Deactivate a department through controlled lifecycle' })
  async deactivate(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(DeactivateEntityRequestSchema)) body: DeactivateEntityRequest,
  ): Promise<DepartmentDto> {
    return this.orgService.deactivateDepartment(ctx, id, body);
  }
}
