import { Body, Controller, Get, Post, HttpCode } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  subscriptionRequestSchema,
  editionRehearsalRequestSchema,
  type SubscriptionRequest,
} from '@erp/contracts';
import { editionRehearsal } from '../../../config/edition-rehearsal';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  CheckMfaInUseCase,
  RequireMfa,
  RequirePermission,
  RequireMinScope,
} from '../../../core/authorization/decorators';
import {
  CurrentAuth,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import { passwordTestInstallation, SubscriptionService } from '../application/subscription.service';

const SubscriptionAssurance = passwordTestInstallation ? CheckMfaInUseCase : RequireMfa;

@ApiTags('Business subscriptions')
@ApiBearerAuth()
@Controller({ path: 'subscriptions', version: '1' })
export class SubscriptionController {
  constructor(private readonly service: SubscriptionService) {}
  @Get()
  @RequirePermission('platform.tenant.manage')
  @RequireMinScope('tenant')
  @SubscriptionAssurance()
  @ApiOperation({
    summary: 'Approved editions, subscriber accounts and terms for this installation',
  })
  overview(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.run(ctx);
  }
  @Get('portal')
  @RequirePermission('platform.company.read')
  @RequireMinScope('company')
  @ApiOperation({
    summary:
      'Read notices and owner-only pending email changes for the verified subscriber company',
  })
  portal(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.portal(ctx);
  }
  @Post()
  @HttpCode(200)
  @RequirePermission('platform.tenant.manage')
  @RequireMinScope('tenant')
  @SubscriptionAssurance()
  @ApiOperation({
    summary: 'Provision a business or apply an audited, versioned subscription change',
    description:
      'Create accepts MY. Only the disposable local edition rehearsal also accepts BD, with synthetic contacts and operator MFA. Plan prices use MYR. Browse returns scoped pages, usage and company counts. Security actions require verified operator MFA and never expose a password. Create provisions the first administrator. Invite issues a replacement. Check invitation.status for provider acceptance, failure or an uncertain outcome. Only loopback installations return a local token. A duplicate request ID does not send again.',
  })
  change(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(
      new ZodValidationPipe(
        editionRehearsal ? editionRehearsalRequestSchema : subscriptionRequestSchema,
      ),
    )
    req: SubscriptionRequest,
  ) {
    return this.service.run(ctx, req);
  }
}
