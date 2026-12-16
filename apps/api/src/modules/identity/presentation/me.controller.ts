import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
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
  @ApiOkResponse({
    description:
      'Workspace grants. Edition-bound companies also include a verified companyLocale. A missing locale confers no edition access.',
    schema: {
      type: 'object',
      properties: {
        companyLocale: {
          type: 'object',
          required: ['edition', 'baseCurrency', 'timezone'],
          properties: {
            edition: { type: 'string', enum: ['MY', 'BD'] },
            baseCurrency: { type: 'string', enum: ['MYR', 'BDT'] },
            timezone: { type: 'string', enum: ['Asia/Kuala_Lumpur', 'Asia/Dhaka'] },
          },
        },
      },
    },
  })
  getMyPermissions(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.workspace.getEffectivePermissions(ctx);
  }
}
