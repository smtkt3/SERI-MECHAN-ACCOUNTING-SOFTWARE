import { Body, Controller, Get, Post, HttpCode } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  clientRequest,
  type ClientRequest,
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
  @Post('client-control')
  @HttpCode(200)
  @RequirePermission('platform.tenant.manage')
  @RequireMinScope('tenant')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Manage versioned subscriber add-ons, synthetic sandboxes and time-limited support requests',
  })
  workspace(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(clientRequest)) req: ClientRequest,
  ) {
    return this.service.workspace(ctx, req, false);
  }
  @Post('client-portal')
  @HttpCode(200)
  @RequirePermission('platform.company.read')
  @RequireMinScope('company')
  @RequireMfa()
  @ApiOperation({
    summary:
      'Subscriber owner approval, withdrawal, activity and authorised read-only connector lookups',
  })
  ownerWorkspace(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(clientRequest)) req: ClientRequest,
  ) {
    return this.service.workspace(ctx, req, true);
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
  @Get('operator-eligibility')
  @RequirePermission('platform.tenant.read')
  @RequireMinScope('tenant')
  @ApiOperation({
    summary:
      'Confirm a dedicated local team identity before MFA enrollment. Returns no operator or business data.',
  })
  eligibility(@CurrentAuth() ctx: AuthenticatedRequestContext) {
    return this.service.eligibility(ctx);
  }

  @Post('delegated')
  @HttpCode(200)
  @RequirePermission('platform.tenant.read')
  @RequireMinScope('tenant')
  @RequireMfa()
  @ApiOperation({
    summary:
      'AAL2 operator panel or role-limited agency action. Only active dedicated delegates, with assignment and action checked in PostgreSQL.',
  })
  delegated(
    @CurrentAuth() ctx: AuthenticatedRequestContext,
    @Body(new ZodValidationPipe(subscriptionRequestSchema)) req: SubscriptionRequest,
  ) {
    return this.service.delegated(ctx, req);
  }
  @Post()
  @HttpCode(200)
  @RequirePermission('platform.tenant.manage')
  @RequireMinScope('tenant')
  @SubscriptionAssurance()
  @ApiOperation({
    summary: 'Provision a business or apply an audited, versioned subscription change',
    description:
      'Owner browse with MFA includes 15-minute replica-local activity, queue and latency counters per returned agency. Desktop operatorPanel shows team and monitoring history. TeamInvite and TeamChange are owner-only. BackupEvidence records an external outcome. Planned domains do not control routing. ' +
      'Settings saves a complete, versioned operator preferences snapshot and reason under MFA. Browse settings for the latest five revisions, delivery for provider activity. CheckDelivery checks the operator binding without sending a message. Payment accepts a configured method. ' +
      'Create accepts MY. Only the disposable local edition rehearsal also accepts BD, with synthetic contacts and operator MFA. Plan prices use MYR. Browse returns scoped pages, usage and company counts. Use capacityHistory or capacityStaff with an agency target for changes and eligible staff. Capacity changes seats, branches, nullable storageMiB, uploadsPaused and staffPaused without changing billing. StaffAccess sets an individual hold by staffId. Both require verified operator MFA, agency id, version and reason. Security actions never expose a password. Create provisions the first administrator. Invite issues a replacement. Check invitation.status for provider acceptance, failure or an uncertain outcome. Only loopback installations return a local token. A duplicate request ID does not send again.',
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
