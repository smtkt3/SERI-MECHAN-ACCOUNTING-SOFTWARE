import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { CurrentUserProfileDto } from '@erp/contracts';
import { AllowUnscopedAuth } from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { WorkspaceService } from '../application/workspace.service';

@ApiTags('Current User Workspace')
@ApiBearerAuth('supabase-jwt')
@AllowUnscopedAuth()
@Controller({ path: 'me', version: '1' })
export class MeController {
  constructor(private readonly workspace: WorkspaceService) {}

  @Get()
  @ApiOperation({
    summary: 'Get authenticated application user profile and active workspace scope',
  })
  getMe(@CurrentAuth() ctx: AuthenticatedRequestContext): CurrentUserProfileDto {
    return this.workspace.getProfile(ctx);
  }

  @Get('tenants')
  @ApiOperation({ summary: 'List active tenants authorised for the authenticated user' })
  getMyTenants(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.workspace.getAuthorisedTenants(ctx);
  }

  @Get('companies')
  @ApiOperation({ summary: 'List active legal companies authorised for the authenticated user' })
  getMyCompanies(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.workspace.getAuthorisedCompanies(ctx);
  }

  @Get('branches')
  @ApiOperation({
    summary: 'List active operational branches authorised for the authenticated user',
  })
  getMyBranches(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.workspace.getAuthorisedBranches(ctx);
  }

  @Get('permissions')
  @ApiOperation({ summary: 'List effective roles and permissions in the active requested scope' })
  getMyPermissions(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.workspace.getEffectivePermissions(ctx);
  }
}
