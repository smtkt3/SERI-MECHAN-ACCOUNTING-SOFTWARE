import { Injectable, Inject } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  subscriberPortalSchema,
  editionRehearsalOverviewSchema,
  editionRehearsalRequestSchema,
  subscriptionOverviewSchema,
  subscriptionResultSchema,
  type SubscriberDelivery,
  type SubscriptionRequest,
  type SubscriptionResult,
} from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';
import { AuthorizationPolicyService } from '../../../core/authorization/authorization-policy.service';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { editionRehearsal, rehearsalOperator } from '../../../config/edition-rehearsal';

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
  email?: string;
  replay?: boolean;
}
export type NativeInvitation =
  | { status: 'accepted'; subject: string }
  | Extract<NonNullable<SubscriptionResult['invitation']>, { status: 'failed' | 'unknown' }>;
export interface SubscriptionPort {
  portal(ctx: AuthenticatedRequestContext): Promise<unknown>;
  verifyOwner(subject: string, email: string): Promise<boolean>;
  recoverOwner(email: string): Promise<NonNullable<SubscriptionResult['invitation']>>;
  readonly delivery: SubscriberDelivery;
  inviteByEmail(email: string): Promise<NativeInvitation>;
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
  async portal(ctx: AuthenticatedRequestContext) {
    this.auth.assertAuthorized(ctx, { permission: 'platform.company.read', isWrite: false });
    if (ctx.scopeLevel !== 'company') subscriptionError('Select a company.', 403);
    return subscriberPortalSchema.parse(await this.store.portal(ctx));
  }
  async run(ctx: AuthenticatedRequestContext, req?: SubscriptionRequest) {
    const test = passwordTestAllowed(ctx);
    this.auth.assertAuthorized(ctx, {
      permission: 'platform.tenant.manage',
      isWrite: !!req && req.command.action !== 'browse',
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
    const command = req?.command;
    if (editionRehearsal) {
      if (
        ctx.tenantId !== rehearsalOperator ||
        ctx.mfaLevel !== 'aal2' ||
        ctx.memberships.user.primaryEmail !== 'operator@edition.example.invalid' ||
        this.store.delivery.mode !== 'local' ||
        (req && !editionRehearsalRequestSchema.safeParse(req).success)
      )
        subscriptionError('This operation requires the isolated edition rehearsal.', 403);
    } else if (command?.action === 'create' && command.edition === 'BD') {
      subscriptionError('Bangladesh subscriptions are unavailable on this installation.', 403);
    }
    if (
      command &&
      ['reset', 'changeEmail', 'syncEmail', 'cancelEmail', 'revoke'].includes(command.action) &&
      (ctx.mfaLevel !== 'aal2' ||
        (command.action !== 'revoke' && this.store.delivery.mode !== 'supabase'))
    )
      subscriptionError(
        'Verified platform access and an active identity provider are required.',
        403,
      );
    if (command?.action === 'changeEmail' && /(?:@|\.)localhost$/i.test(command.newEmail))
      subscriptionError('Enter the owner’s real sign-in email.');
    if (
      this.store.delivery.mode === 'supabase' &&
      (command?.action === 'create' || command?.action === 'profile')
    ) {
      const email = command.email.toLowerCase();
      if (email.endsWith('.localhost') || email.endsWith('@localhost'))
        subscriptionError('Enter the owner’s real sign-in email.');
      const { businesses } = subscriptionOverviewSchema.parse(
        await this.store.execute(ctx, {
          requestId: randomUUID(),
          command: {
            action: 'browse',
            query: { page: 1, search: email.slice(0, 100), filter: 'All', view: 'directory' },
          },
        }),
      );
      for (const b of businesses) {
        const sameEmail = b.email.toLowerCase() === email;
        if (command.action === 'profile' && b.id === command.id) {
          if (b.linked && !sameEmail)
            subscriptionError('A linked sign-in email cannot be changed here.');
        } else if (sameEmail && (command.action !== 'create' || b.code !== command.code)) {
          subscriptionError('Another business already uses this sign-in email.');
        }
      }
    }
    const data = await this.store.execute(ctx, req);
    if (!req || req.command.action === 'browse') {
      if (editionRehearsal) {
        return {
          ...editionRehearsalOverviewSchema.parse(data),
          delivery: this.store.delivery,
          rehearsal: true,
        };
      }
      return { ...subscriptionOverviewSchema.parse(data), delivery: this.store.delivery };
    }
    if (data.error) subscriptionError(data.error);
    if (!data.replay && (req.command.action === 'reset' || req.command.action === 'syncEmail')) {
      if (!data.subject || !data.email || !(await this.store.verifyOwner(data.subject, data.email)))
        subscriptionError(
          'The identity provider has not confirmed this email for the linked owner. Check the owner account and retry.',
        );
      if (req.command.action === 'reset')
        return subscriptionResultSchema.parse({
          id: data.id,
          invitation: await this.store.recoverOwner(data.email),
        });
      const verified = await this.store.execute(ctx, req, data.subject);
      if (verified.error) subscriptionError(verified.error);
      return subscriptionResultSchema.parse(verified);
    }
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
    const native = this.store.delivery.mode === 'supabase';
    const hosted = native || this.store.delivery.mode === 'resend';
    const recipient = hosted
      ? (data.email ??
        subscriptionOverviewSchema
          .parse(await this.store.execute(ctx))
          .businesses.find(
            (b) =>
              b.id === cmd.id &&
              b.version === cmd.version &&
              b.login === data.login &&
              !b.suspended,
          )?.email)
      : undefined;
    if (hosted && !recipient) subscriptionError('The business changed. Refresh and try again.');
    if (native && recipient) {
      const unknown = { id: cmd.id, invitation: { status: 'unknown' as const } };
      try {
        const result = await this.store.inviteByEmail(recipient);
        if (result.status !== 'accepted')
          return subscriptionResultSchema.parse({ id: cmd.id, invitation: result });
        if (data.subject && result.subject !== data.subject) return unknown;
        const linked = await this.store.execute(ctx, req, result.subject);
        if (linked.error || linked.replay || linked.id !== cmd.id) return unknown;
        return subscriptionResultSchema.parse({
          id: linked.id,
          invitation: { status: 'accepted', recipient },
        });
      } catch {
        // Supabase may already have sent mail. Never repeat a send on an uncertain link.
        return unknown;
      }
    }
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
