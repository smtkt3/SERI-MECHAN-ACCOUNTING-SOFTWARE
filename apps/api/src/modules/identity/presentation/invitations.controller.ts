import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AcceptInvitationRequestSchema,
  CreateInvitationRequestSchema,
  OffsetPaginationQuerySchema,
  UuidParamSchema,
  type AcceptInvitationRequest,
  type CreateInvitationRequest,
  type InvitationDto,
  type OffsetPaginatedResult,
  type OffsetPaginationQuery,
  type VerifiedJwtIdentity,
} from '@erp/contracts';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  AllowProvisioningAuth,
  RequireMinScope,
  RequirePermission,
} from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  CurrentVerifiedJwt,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { InvitationService } from '../application/invitation.service';

@ApiTags('User Invitations')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'invitations', version: '1' })
export class InvitationsController {
  constructor(private readonly invitationService: InvitationService) {}

  @Get()
  @RequirePermission('identity.invitation.read')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'List user onboarding invitations within authorised scope' })
  async list(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(OffsetPaginationQuerySchema)) query: OffsetPaginationQuery,
  ): Promise<OffsetPaginatedResult<InvitationDto>> {
    return this.invitationService.listInvitations(ctx, query.page, query.limit);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('identity.user.invite')
  @RequireMinScope('company')
  @ApiOperation({
    summary:
      'Create a single-use scoped onboarding invitation (local capture adapter; zero real emails)',
  })
  async create(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(CreateInvitationRequestSchema)) body: CreateInvitationRequest,
  ): Promise<InvitationDto> {
    return this.invitationService.createInvitation(ctx, body);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('identity.invitation.cancel')
  @RequireMinScope('company')
  @ApiOperation({ summary: 'Cancel a pending user onboarding invitation' })
  async cancel(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Param('id', new ZodValidationPipe(UuidParamSchema)) id: string,
  ): Promise<InvitationDto> {
    return this.invitationService.cancelInvitation(ctx, id);
  }

  @Post('accept')
  @HttpCode(HttpStatus.OK)
  @AllowProvisioningAuth()
  @ApiOperation({
    summary:
      'Atomically accept a single-use onboarding invitation bound strictly to verified JWT identity',
  })
  async accept(
    @CurrentVerifiedJwt() verifiedJwt: VerifiedJwtIdentity,
    @Body(new ZodValidationPipe(AcceptInvitationRequestSchema)) body: AcceptInvitationRequest,
  ) {
    return this.invitationService.acceptInvitation(verifiedJwt, body);
  }
}
