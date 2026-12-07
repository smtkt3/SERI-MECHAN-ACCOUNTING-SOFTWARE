import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  updateCompanyPortalSettingsSchema,
  type UpdateCompanyPortalSettings,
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
import { PortalSettingsService } from '../application/portal-settings.service';

@ApiTags('Integration Settings')
@ApiBearerAuth('supabase-jwt')
@RequireMinScope('company')
@Controller({ path: 'integrations/portal-settings', version: '1' })
export class PortalSettingsController {
  constructor(private readonly service: PortalSettingsService) {}

  @Get()
  @RequirePermission('platform.company.read')
  @ApiOperation({ summary: 'Read the selected company’s provider portal preferences' })
  get(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.get(ctx);
  }

  @Patch()
  @RequirePermission('platform.company.update')
  @RequireMfa()
  @ApiOperation({ summary: 'Save the selected company’s MyInvois portal environment' })
  update(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(updateCompanyPortalSettingsSchema))
    body: UpdateCompanyPortalSettings,
  ) {
    return this.service.update(ctx, body);
  }
}
