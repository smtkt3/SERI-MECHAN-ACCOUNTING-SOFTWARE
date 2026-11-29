import { Body, Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  GrantMembershipRequestSchema,
  UserStatusTransitionRequestSchema,
  UuidParamSchema,
  type GrantMembershipRequest,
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
import { UserManagementService } from '../application/user-management.service';

@ApiTags('Memberships')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'memberships', version: '1' })
export class MembershipsController {
  constructor(private readonly userService: UserManagementService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('identity.membership.manage')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({ summary: 'Grant company or branch membership to an active tenant user' })
  async grant(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(GrantMembershipRequestSchema)) body: GrantMembershipRequest,
  ) {
    return this.userService.grantMembership(ctx, body);
  }

  @Post('tenant/:id/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('identity.membership.manage')
  @RequireMinScope('tenant')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Revoke a tenant membership (serialized with last-admin lock; cascades within this tenant ONLY)',
  })
  async revokeTenant(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UserStatusTransitionRequestSchema))
    body: UserStatusTransitionRequest,
  ) {
    return this.userService.revokeTenantMembership(ctx, id, body.reason);
  }

  @Post(':id/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('identity.membership.manage')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Revoke a company membership and cascade-revoke dependent branch memberships and company/branch roles',
  })
  async revokeCompany(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UserStatusTransitionRequestSchema))
    body: UserStatusTransitionRequest,
  ) {
    return this.userService.revokeCompanyMembership(ctx, id, body.reason);
  }

  @Post('branch/:id/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('identity.membership.manage')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary: 'Revoke a branch membership and cascade-revoke dependent branch role assignments',
  })
  async revokeBranch(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UserStatusTransitionRequestSchema))
    body: UserStatusTransitionRequest,
  ) {
    return this.userService.revokeBranchMembership(ctx, id, body.reason);
  }
}
