import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  PasswordResetRequestSchema,
  accessUpdateSchema,
  branchAccessUpdateSchema,
  type BranchAccessUpdate,
  type AccessUpdate,
  type PasswordResetRequest,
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

  @Get('branch-access')
  @RequirePermission('identity.role.assign')
  @RequireMinScope('company')
  @ApiOperation({
    summary: 'List company branches and the branch limits for each active staff member',
  })
  branches(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.userService.branchAccess(ctx);
  }

  @Post('branch-access')
  @HttpCode(200)
  @RequirePermission('identity.role.assign')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({ summary: 'Replace one employee’s branch assignments without granting roles' })
  saveBranches(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(branchAccessUpdateSchema)) input: BranchAccessUpdate,
  ) {
    return this.userService.branchAccess(ctx, input);
  }

  @Get('section-history')
  @RequirePermission('identity.role.assign')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'Review recent staff section permission changes in this company' })
  history(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.userService.sectionAccess(ctx);
  }

  @Get(':id/sections')
  @RequirePermission('identity.role.assign')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'Read the selected employee’s section permissions and revisions' })
  sections(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
  ) {
    return this.userService.sectionAccess(ctx, id);
  }

  @Post(':id/sections')
  @HttpCode(200)
  @RequirePermission('identity.role.assign')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary: 'Replace section limits within an employee’s existing role permissions',
  })
  saveSections(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(accessUpdateSchema)) input: AccessUpdate,
  ) {
    return this.userService.sectionAccess(ctx, id, input);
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

  @Post(':id/password-reset')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission('identity.user.invite')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary: 'Request password recovery at an active staff member’s registered mailbox',
  })
  async requestReset(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
    @Body(new ZodValidationPipe(PasswordResetRequestSchema)) body: PasswordResetRequest,
  ) {
    return this.userService.requestPasswordReset(ctx, id, body.origin);
  }

  @Get(':id/company-access')
  @RequirePermission('identity.role.read')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'Inspect company membership and active direct role assignments' })
  async getCompanyAccess(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
  ) {
    return this.userService.getCompanyUserAccess(ctx, id);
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
