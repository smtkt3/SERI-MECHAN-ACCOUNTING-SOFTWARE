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
  CreateBranchRequestSchema,
  DeactivateEntityRequestSchema,
  OrganisationListQuerySchema,
  UpdateBranchRequestSchema,
  UuidParamSchema,
  type BranchDto,
  type CreateBranchRequest,
  type DeactivateEntityRequest,
  type OffsetPaginatedResult,
  type OrganisationListQuery,
  type UpdateBranchRequest,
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

@ApiTags('Branches')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'branches', version: '1' })
export class BranchesController {
  constructor(private readonly orgService: OrganisationManagementService) {}

  @Get()
  @RequirePermission('platform.branch.read')
  @RequireMinScope('branch')
  @ApiOperation({
    summary: 'List operational branches within authorised tenant/company/branch scope',
  })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(OrganisationListQuerySchema)) query: OrganisationListQuery,
  ): Promise<OffsetPaginatedResult<BranchDto>> {
    return this.orgService.listBranches(ctx, query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('platform.branch.create')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'Create an operational branch under an authorised legal company' })
  async create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(CreateBranchRequestSchema)) body: CreateBranchRequest,
  ): Promise<BranchDto> {
    return this.orgService.createBranch(ctx, body);
  }

  @Get(':id')
  @RequirePermission('platform.branch.read')
  @RequireMinScope('branch')
  @ApiOperation({ summary: 'Retrieve an operational branch by ID within authorised scope' })
  async getById(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
  ): Promise<BranchDto> {
    return this.orgService.getBranchById(ctx, id);
  }

  @Patch(':id')
  @RequirePermission('platform.branch.update')
  @RequireMinScope('branch')
  @ApiOperation({
    summary: 'Update an operational branch with optimistic concurrency version check',
  })
  async update(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UpdateBranchRequestSchema)) body: UpdateBranchRequest,
  ): Promise<BranchDto> {
    return this.orgService.updateBranch(ctx, id, body);
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('platform.branch.deactivate')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({ summary: 'Deactivate an operational branch through controlled lifecycle' })
  async deactivate(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(DeactivateEntityRequestSchema)) body: DeactivateEntityRequest,
  ): Promise<BranchDto> {
    return this.orgService.deactivateBranch(ctx, id, body);
  }
}
