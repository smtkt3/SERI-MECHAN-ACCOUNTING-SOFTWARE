import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { PermissionDto } from '@erp/contracts';
import { RequireMinScope, RequirePermission } from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { RoleManagementService } from '../application/role-management.service';

@ApiTags('Permissions')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'permissions', version: '1' })
export class PermissionsController {
  constructor(private readonly roleService: RoleManagementService) {}

  @Get()
  @RequirePermission('identity.permission.read')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'List the read-only version-controlled permission registry' })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
  ): Promise<{ items: readonly PermissionDto[] }> {
    const items = await this.roleService.listPermissions(ctx);
    return { items };
  }
}
