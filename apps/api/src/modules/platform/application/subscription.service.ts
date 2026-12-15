import { Injectable, Inject } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  subscriptionOverviewSchema,
  subscriptionResultSchema,
  type SubscriberDelivery,
  type SubscriptionRequest,
  type SubscriptionResult,
} from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';

export const SUBSCRIPTIONS = Symbol('subscriptions');
// ADR-037. Only the explicitly installed loopback test realm uses the alternative
// assurance path. Normal subscriptions still require the MFA guard and AAL2.
export const passwordTestInstallation =
  process.env.NODE_ENV === 'development' &&
  process.env.ERP_SUBSCRIPTIONS_LOCAL === '1' &&
  process.env.SUPABASE_URL === 'https://127.0.0.1:54877' &&
  process.env.DATABASE_URL?.endsWith('/seri_subscriptions_test') === true &&
  !!process.env.PLATFORM_TEST_UNTIL;

function passwordTestAllowed(ctx: AuthenticatedRequestContext) {
  const until = Date.parse(process.env.PLATFORM_TEST_UNTIL ?? '');
  const now = Date.now();
  return (
    passwordTestInstallation &&
    ctx.mfaLevel === 'aal1' &&
    ctx.tenantId === '019b4a00-0faa-7000-8000-000000000067' &&
    ctx.memberships.user.primaryEmail === 'super-admin@test.platform.serimechan.localhost' &&
    now < until &&
    until - now <= 168 * 3600000
  );
}
export interface Result {
  error?: string;
  id?: string;
  login?: string;
  subject?: string;
  replay?: boolean;
}
export interface SubscriptionPort {
  readonly delivery: SubscriberDelivery;
  send(message: {
    recipient: string;
    login: string;
    token: string;
    requestId: string;
  }): Promise<NonNullable<SubscriptionResult['invitation']>>;
  execute(
    ctx: AuthenticatedRequestContext,
    req?: SubscriptionRequest,
    subject?: string,
  ): Promise<Result>;
  invite(login: string, subject?: string): Promise<{ subject: string; token: string }>;
}
export function subscriptionError(message: string, statusCode = 409): never {
  throw new DomainRuleViolationError({
    message,
    statusCode,
    code: 'SUBSCRIPTION_ACTION_FAILED',
    slug: 'subscription-action-failed',
  });
}
@Injectable()
export class SubscriptionService {
  constructor(
    @Inject(SUBSCRIPTIONS) private readonly store: SubscriptionPort,
    private readonly auth: AuthorizationPolicyService,
  ) {}
  async run(ctx: AuthenticatedRequestContext, req?: SubscriptionRequest) {
    const test = passwordTestAllowed(ctx);
    this.auth.assertAuthorized(ctx, {
      permission: 'platform.tenant.manage',
      isWrite: !!req,
      requireMfa: !test,
    });
    if (
      !ctx.isPlatformAdmin ||
      ctx.scopeLevel !== 'tenant' ||
      (ctx.mfaLevel !== 'aal2' && !test) ||
      !ctx.roleCodes.includes('platform_super_admin')
    )
      subscriptionError('Platform administrator verification required.', 403);
    if (
      this.store.delivery.mode === 'pending' &&
      (req?.command.action === 'invite' || req?.command.action === 'create')
    )
      subscriptionError('Configure the verified sending domain before inviting a business.');
    const data = await this.store.execute(ctx, req);
    if (!req) return { ...subscriptionOverviewSchema.parse(data), delivery: this.store.delivery };
    if (data.error) subscriptionError(data.error);
    if (data.replay || (req.command.action !== 'invite' && req.command.action !== 'create'))
      return subscriptionResultSchema.parse(data);
    if (req.command.action === 'invite') return this.issue(ctx, req, data);
    // The business is committed. Keep a failed invitation separate from a failed create.
    if (!data.id) subscriptionError('Refresh to check whether the business was saved.');
    try {
      const request: SubscriptionRequest = {
        requestId: randomUUID(),
        command: { action: 'invite', id: data.id, version: 1 },
      };
      return await this.issue(ctx, request, await this.store.execute(ctx, request));
    } catch {
      return subscriptionResultSchema.parse({ id: data.id, invitation: { status: 'unknown' } });
    }
  }
  private async issue(ctx: AuthenticatedRequestContext, req: SubscriptionRequest, data: Result) {
    const cmd = req.command;
    if (cmd.action !== 'invite' || data.error || data.replay)
      subscriptionError('Refresh before issuing another invitation.');
    if (!data.login) subscriptionError('Cannot invite this owner.');
    // Only the version-checked stored contact is eligible. The browser cannot supply a destination.
    const hosted = this.store.delivery.mode === 'resend';
    const recipient = hosted
      ? subscriptionOverviewSchema
          .parse(await this.store.execute(ctx))
          .businesses.find(
            (b) =>
              b.id === cmd.id &&
              b.version === cmd.version &&
              b.login === data.login &&
              !b.suspended,
          )?.email
      : undefined;
    if (hosted && !recipient) subscriptionError('The business changed. Refresh and try again.');
    const invitation = await this.store.invite(data.login, data.subject);
    const linked = await this.store.execute(ctx, req, invitation.subject);
    if (linked.error) subscriptionError(linked.error);
    if (linked.replay) subscriptionError('Refresh the business before issuing another invitation.');
    if (linked.id !== cmd.id) subscriptionError('The business changed. Refresh and try again.');
    if (!hosted)
      return subscriptionResultSchema.parse({
        id: linked.id,
        invitation: { status: 'local', token: invitation.token },
      });
    if (!recipient) subscriptionError('The business needs an owner email.');
    const result = await this.store.send({
      login: data.login,
      recipient,
      token: invitation.token,
      requestId: req.requestId,
    });
    return subscriptionResultSchema.parse({ id: linked.id, invitation: result });
  }
}
