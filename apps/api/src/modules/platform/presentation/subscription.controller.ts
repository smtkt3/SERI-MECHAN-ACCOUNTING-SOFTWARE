import { Body, Controller, Get, Post, HttpCode } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { subscriptionRequestSchema, type SubscriptionRequest } from '@erp/contracts';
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

@ApiTags('Malaysian subscriptions')
@ApiBearerAuth()
@Controller({ path: 'subscriptions', version: '1' })
export class SubscriptionController {
  constructor(private readonly service: SubscriptionService) {}
  @Get()
  @RequirePermission('platform.tenant.manage')
  @RequireMinScope('tenant')
  @SubscriptionAssurance()
  @ApiOperation({
    summary: 'Platform administrator overview of Malaysian subscriber accounts and terms',
  })
  overview(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.run(ctx);
  }
  @Post()
  @HttpCode(200)
  @RequirePermission('platform.tenant.manage')
  @RequireMinScope('tenant')
  @SubscriptionAssurance()
  @ApiOperation({
    summary: 'Provision a Malaysian business or apply an audited, versioned subscription change',
    description:
      'Create provisions the first administrator and sends the one-time invitation to the stored owner email. Invite issues a replacement. Check invitation.status for provider acceptance, failure or an uncertain outcome. Only loopback installations return a local token. A duplicate request ID does not send again.',
  })
  change(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(subscriptionRequestSchema)) req: SubscriptionRequest,
  ) {
    return this.service.run(ctx, req);
  }
}
