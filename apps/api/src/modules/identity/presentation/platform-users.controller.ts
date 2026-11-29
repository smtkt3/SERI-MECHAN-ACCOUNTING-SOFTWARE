import { Body, Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  UserStatusTransitionRequestSchema,
  UuidParamSchema,
  type UserStatusTransitionRequest,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { RequireMfa, RequirePermission } from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { UserManagementService } from '../application/user-management.service';

@ApiTags('Platform Global User Lifecycle')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'platform/users', version: '1' })
export class PlatformUsersController {
  constructor(private readonly userService: UserManagementService) {}

  @Post(':id/suspend')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('platform.tenant.manage')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Globally suspend a user account across all tenants (Platform Super Admin + MFA AAL2 ONLY)',
  })
  async suspendGlobal(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UserStatusTransitionRequestSchema))
    body: UserStatusTransitionRequest,
  ) {
    return this.userService.suspendGlobalUser(ctx, id, body.reason);
  }

  @Post(':id/activate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('platform.tenant.manage')
  @RequireMfa()
  @ApiOperation({
    summary: 'Globally reactivate a suspended user account (Platform Super Admin + MFA AAL2 ONLY)',
  })
  async activateGlobal(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UserStatusTransitionRequestSchema))
    body: UserStatusTransitionRequest,
  ) {
    return this.userService.activateGlobalUser(ctx, id, body.reason);
  }
}
