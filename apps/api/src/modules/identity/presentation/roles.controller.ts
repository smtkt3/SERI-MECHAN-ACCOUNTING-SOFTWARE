import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CreateRoleRequestSchema,
  UpdateRoleRequestSchema,
  UuidParamSchema,
  type CreateRoleRequest,
  type RoleDto,
  type UpdateRoleRequest,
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
import { RoleManagementService } from '../application/role-management.service';

@ApiTags('Roles')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'roles', version: '1' })
export class RolesController {
  constructor(private readonly roleService: RoleManagementService) {}

  @Get()
  @RequirePermission('identity.role.read')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'List protected system role templates and tenant custom roles' })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly RoleDto[] }> {
    const items = await this.roleService.listRoles(ctx);
    return { items };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('identity.role.create')
  @RequireMinScope('tenant')
  @RequireMfa()
  @ApiOperation({ summary: 'Create a custom tenant-scoped role (subject to delegation rules)' })
  async create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(CreateRoleRequestSchema)) body: CreateRoleRequest,
  ): Promise<RoleDto> {
    return this.roleService.createRole(ctx, body);
  }

  @Patch(':id')
  @RequirePermission('identity.role.update')
  @RequireMinScope('tenant')
  @RequireMfa()
  @ApiOperation({ summary: 'Update a custom tenant role (protected system roles are immutable)' })
  async update(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UpdateRoleRequestSchema)) body: UpdateRoleRequest,
  ): Promise<RoleDto> {
    return this.roleService.updateRole(ctx, id, body);
  }
}
