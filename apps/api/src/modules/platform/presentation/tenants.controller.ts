import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { TenantSummaryDto } from '@erp/contracts';
import { RequirePermission } from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { OrganisationManagementService } from '../application/organisation-management.service';

@ApiTags('Tenants')
@ApiBearerAuth('supabase-jwt')
@Controller({ path: 'tenants', version: '1' })
export class TenantsController {
  constructor(private readonly orgService: OrganisationManagementService) {}

  @Get()
  @RequirePermission('platform.tenant.read')
  @ApiOperation({ summary: 'List tenants authorised for the current user' })
  listAuthorisedTenants(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    const items = this.orgService.listAuthorisedTenants(ctx);
    return { items };
  }

  @Get('current')
  @RequirePermission('platform.tenant.read')
  @ApiOperation({ summary: 'Get details of the currently active tenant' })
  async getCurrentTenant(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
  ): Promise<TenantSummaryDto> {
    return this.orgService.getCurrentTenant(ctx);
  }
}
