import { Body, Controller, Get, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  brandQuerySchema,
  companyPrintingSchema,
  type CompanyPrinting,
  type BrandQuery,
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

  @Get('branding')
  @RequirePermission('platform.company.read')
  @ApiOperation({
    summary: 'Company workspace identity, receipt currency and versioned document design',
  })
  printing(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Query(new ZodValidationPipe(brandQuerySchema)) query: BrandQuery,
  ) {
    return this.service.printing(ctx, query);
  }
  @Patch('branding')
  @RequirePermission('platform.company.update')
  @RequireMfa()
  @ApiOperation({
    summary: 'Save company branding and receipt display preferences as a new revision',
  })
  savePrinting(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(companyPrintingSchema)) input: CompanyPrinting,
  ) {
    return this.service.savePrinting(ctx, input);
  }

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
