import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  OffsetPaginationQuerySchema,
  UserStatusTransitionRequestSchema,
  UuidParamSchema,
  type OffsetPaginatedResult,
  type OffsetPaginationQuery,
  type UserStatusTransitionRequest,
  type UserSummaryDto,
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

@ApiTags('Users')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'users', version: '1' })
export class UsersController {
  constructor(private readonly userService: UserManagementService) {}

  @Get()
  @RequirePermission('identity.user.read')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'List application users within authorised tenant/company scope' })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(OffsetPaginationQuerySchema)) query: OffsetPaginationQuery,
  ): Promise<OffsetPaginatedResult<UserSummaryDto>> {
    return this.userService.listUsers(ctx, query.page, query.limit);
  }

  @Get(':id')
  @RequirePermission('identity.user.read')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'Get application user details within authorised scope' })
  async getById(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
  ): Promise<UserSummaryDto> {
    return this.userService.getUserById(ctx, id);
  }

  @Post(':id/suspend')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('identity.user.suspend')
  @RequireMinScope('tenant')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Suspend a user membership strictly within the active tenant (never affects unrelated tenants; serialized with last-admin lock)',
  })
  async suspend(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UserStatusTransitionRequestSchema))
    body: UserStatusTransitionRequest,
  ): Promise<UserSummaryDto> {
    return this.userService.suspendUser(ctx, id, body.reason);
  }

  @Post(':id/activate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('identity.user.suspend')
  @RequireMinScope('tenant')
  @RequireMfa()
  @ApiOperation({
    summary: 'Reactivate a suspended user membership strictly within the active tenant',
  })
  async activate(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(UserStatusTransitionRequestSchema))
    body: UserStatusTransitionRequest,
  ): Promise<UserSummaryDto> {
    return this.userService.activateUser(ctx, id, body.reason);
  }
}
