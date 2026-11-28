import { Body, Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AssignRoleRequestSchema,
  UserStatusTransitionRequestSchema,
  UuidParamSchema,
  type AssignRoleRequest,
  type RoleAssignmentDto,
  type UserStatusTransitionRequest,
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

@ApiTags('Role Assignments')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'role-assignments', version: '1' })
export class RoleAssignmentsController {
  constructor(private readonly roleService: RoleManagementService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('identity.role.assign')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Assign a scoped RBAC role to a tenant user (blocks privilege escalation & self-granting)',
  })
  async assign(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(AssignRoleRequestSchema)) body: AssignRoleRequest,
  ): Promise<RoleAssignmentDto> {
    return this.roleService.assignRole(ctx, body);
  }

  @Post(':id/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('identity.role.assign')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({ summary: 'Revoke a scoped RBAC role assignment (prevents last-admin lockout)' })
  async revoke(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UserStatusTransitionRequestSchema))
    body: UserStatusTransitionRequest,
  ): Promise<RoleAssignmentDto> {
    return this.roleService.revokeRoleAssignment(ctx, id, body.reason);
  }
}
