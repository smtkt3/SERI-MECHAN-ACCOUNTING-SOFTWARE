import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '@erp/database';
import type { SubscriptionRequest } from '@erp/contracts';
import { z } from 'zod';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import { ApiConfigService } from '../../../config/api-config.service';
import { hostedSubscribers } from '../../../config/subscription-mode';
import { deliverInvitation, mailSettings } from './subscriber-email';
import {
  toDatabaseTenantScope,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import {
  subscriptionError,
  type SubscriptionPort,
  type Result,
} from '../application/subscription.service';

@Injectable()
export class SubscriptionRepository implements SubscriptionPort {
  private readonly settings =
    hostedSubscribers && process.env.ERP_SUBSCRIBER_RESEND_KEY
      ? mailSettings.parse({
          origin: process.env.ERP_SUBSCRIBER_ORIGIN,
          from: process.env.ERP_SUBSCRIBER_EMAIL_FROM,
          key: process.env.ERP_SUBSCRIBER_RESEND_KEY,
        })
      : undefined;
  readonly delivery = this.settings
    ? { mode: 'resend' as const, signIn: this.settings.origin + '/sign-in' }
    : hostedSubscribers
      ? { mode: 'pending' as const, signIn: (process.env.ERP_SUBSCRIBER_ORIGIN ?? '') + '/sign-in' }
      : { mode: 'local' as const, signIn: 'https://localhost:54877/sign-in' };
  constructor(
    private readonly db: DatabaseLifecycleService,
    private readonly config: ApiConfigService,
  ) {
    if (
      hostedSubscribers &&
      (!this.config.supabaseServiceRoleKey ||
        !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(this.config.supabaseUrl ?? '') ||
        !/^https:\/\/[a-z0-9-]+\.up\.railway\.app$/.test(process.env.ERP_SUBSCRIBER_ORIGIN ?? '') ||
        process.env.CORS_ALLOWED_ORIGINS !== process.env.ERP_SUBSCRIBER_ORIGIN)
    )
      throw new Error('Subscriber service configuration is incomplete.');
  }
  send(message: Parameters<typeof deliverInvitation>[1]) {
    if (!this.settings) subscriptionError('Email delivery is not configured.', 503);
    return deliverInvitation(this.settings, message);
  }
  async execute(ctx: AuthenticatedRequestContext, req?: SubscriptionRequest, subject?: string) {
    const command = JSON.stringify(req?.command ?? { action: 'list' });
    const hash = createHash('sha256').update(command).digest('hex');
    return this.db.runInTenantTransaction(toDatabaseTenantScope(ctx), async (tx) => {
      const [row] = await tx.$queryRaw<
        { result: Result }[]
      >(Prisma.sql`SELECT platform.subscription_console(
    ${ctx.externalSubject},${ctx.mfaLevel},${req?.requestId ?? null}::uuid,${hash},${command}::jsonb,${subject ?? null}::uuid) AS result`);
      if (!row) subscriptionError('Subscription service did not respond.', 503);
      return row.result;
    });
  }
  async invite(login: string, subject?: string) {
    const key = this.config.supabaseServiceRoleKey;
    const url = this.config.supabaseUrl;
    if (
      !key ||
      !url ||
      (!this.settings &&
        (url !== 'https://127.0.0.1:54877' || this.config.nodeEnv !== 'development'))
    )
      subscriptionError('Invitations are unavailable.', 503);
    const email = login + '@subscriber.serimechan.localhost';
    const res = await fetch(url + '/auth/v1/admin/generate_link', {
      method: 'POST',
      headers: {
        apikey: key,
        ...(!key.startsWith('sb_secret_') && { Authorization: 'Bearer ' + key }),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ type: 'invite', email }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok)
      subscriptionError(
        'Invitation unavailable. Check whether this administrator has already activated their account.',
      );
    const body = z
      .object({ id: z.uuid(), email: z.literal(email), hashed_token: z.string().min(20) })
      .parse(await res.json());
    if (subject && body.id !== subject) subscriptionError('The administrator identity changed.');
    return { subject: body.id, token: body.hashed_token };
  }
}
