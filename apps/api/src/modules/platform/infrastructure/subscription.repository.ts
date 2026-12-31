import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '@erp/database';
import {
  clientWorkspace,
  privateOperator,
  clientLookupResult,
  type ClientRequest,
  type SubscriptionRequest,
} from '@erp/contracts';
import { clientConnectors, checkClientConnector } from './client-connectors';
import { z } from 'zod';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import { ApiConfigService } from '../../../config/api-config.service';
import {
  hostedSubscribers,
  localSupabaseSubscribers,
  privateOperatorProfile,
} from '../../../config/subscription-mode';
import { editionRehearsal, rehearsalIdentity } from '../../../config/edition-rehearsal';
import { sendSupabaseInvite } from './supabase-invitation';
import { deliverInvitation, mailSettings } from './subscriber-email';
import {
  toDatabaseTenantScope,
  type AuthenticatedRequestContext,
} from '../../../core/tenancy/authenticated-context';
import {
  subscriptionError,
  type SubscriptionPort,
  type DeliveryEvent,
  type Result,
} from '../application/subscription.service';

@Injectable()
export class SubscriptionRepository implements SubscriptionPort, OnApplicationBootstrap {
  private readonly settings =
    hostedSubscribers && process.env.ERP_SUBSCRIBER_RESEND_KEY
      ? mailSettings.parse({
          origin: process.env.ERP_SUBSCRIBER_ORIGIN,
          from: process.env.ERP_SUBSCRIBER_EMAIL_FROM,
          key: process.env.ERP_SUBSCRIBER_RESEND_KEY,
        })
      : undefined;
  private readonly privateMail =
    process.env.ERP_STAGING_INVITES === 'MY' &&
    !!process.env.ERP_MAIL_AUTH &&
    !hostedSubscribers &&
    !localSupabaseSubscribers &&
    !editionRehearsal &&
    process.env.SUPABASE_URL === 'https://127.0.0.1:54877' &&
    process.env.CORS_ALLOWED_ORIGINS === 'https://my-staging.seritrip.com';
  readonly delivery = privateOperatorProfile
    ? { mode: 'pending' as const, signIn: privateOperator.signIn }
    : this.privateMail
      ? { mode: 'resend' as const, signIn: 'https://my-staging.seritrip.com/sign-in' }
      : localSupabaseSubscribers
        ? { mode: 'supabase' as const, signIn: 'http://127.0.0.1:54877/sign-in' as const }
        : this.settings
          ? { mode: 'resend' as const, signIn: this.settings.origin + '/sign-in' }
          : hostedSubscribers
            ? {
                mode: 'pending' as const,
                signIn: (process.env.ERP_SUBSCRIBER_ORIGIN ?? '') + '/sign-in',
              }
            : {
                mode: 'local' as const,
                signIn: editionRehearsal
                  ? 'https://localhost:54897/sign-in'
                  : 'https://localhost:54877/sign-in',
              };
  constructor(
    private readonly db: DatabaseLifecycleService,
    private readonly config: ApiConfigService,
  ) {
    if (
      hostedSubscribers &&
      (!this.config.supabaseServiceRoleKey ||
        !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(this.config.supabaseUrl ?? '') ||
        (!localSupabaseSubscribers &&
          !/^https:\/\/[a-z0-9-]+\.up\.railway\.app$/.test(
            process.env.ERP_SUBSCRIBER_ORIGIN ?? '',
          )) ||
        process.env.CORS_ALLOWED_ORIGINS !== process.env.ERP_SUBSCRIBER_ORIGIN)
    )
      throw new Error('Subscriber service configuration is incomplete.');
  }

  // Only installations exposing the operator console register this provider.
  // Let concurrent console reads reuse connections from the first request.
  // The existing pool owns TLS, connection deadlines, idle eviction and shutdown.
  async onApplicationBootstrap(): Promise<void> {
    const pool = this.db.getPool();
    if (!pool) return;
    const target = Math.min(4, this.config.databasePoolMax);
    const attempts = await Promise.allSettled(
      Array.from({ length: target }, async () => {
        const client = await pool.connect();
        client.release();
      }),
    );
    const failed = attempts.filter((attempt) => attempt.status === 'rejected').length;
    // Keep liveness available on connection failure. Readiness independently
    // performs a live probe, and no operator or tenant data is read at startup.
    if (failed) {
      Logger.warn(
        { event: 'database.operator.startup.incomplete', target, failed },
        SubscriptionRepository.name,
      );
    }
  }

  async workspace(ctx: AuthenticatedRequestContext, req: ClientRequest) {
    const run = (request: ClientRequest, outcome: string | null = null) =>
      this.db.runInTenantTransaction(toDatabaseTenantScope(ctx), async (tx) => {
        const [row] = await tx.$queryRaw<{ result: unknown }[]>(
          Prisma.sql`SELECT platform.client_workspace(${ctx.externalSubject},${ctx.mfaLevel},${JSON.stringify(request)}::jsonb,${outcome}::text) AS result`,
        );
        const err = z.strictObject({ error: z.string() }).safeParse(row?.result);
        if (err.success) subscriptionError(err.data.error);
        const state = clientWorkspace.parse(row?.result);
        if (state.id !== req.id) subscriptionError('Incorrect client scope.', 403);
        return state;
      });
    const { change } = req;
    const providers = clientConnectors(req.id);
    let outcome: string | null = null;
    let result;
    if (change.type === 'test' || change.type === 'lookup' || change.type === 'publish') {
      const before = await run({ ...req, change: { type: 'read' } });
      if (before.version !== req.version || !before.active)
        subscriptionError('Refresh the business and check subscription access.');
      if (change.type === 'publish') {
        if (
          before.connectors.some(
            (c) => before.sandbox?.settings[c.kind] && (!providers[c.kind] || c.last !== 'passed'),
          )
        )
          subscriptionError('Configure and successfully test every enabled API before activation.');
      } else {
        if (
          !before.live[change.kind] &&
          !(change.type === 'test' && before.sandbox?.settings[change.kind])
        )
          subscriptionError('Connector unavailable.', 403);
        const response = await checkClientConnector(
          before.id,
          change.kind,
          change.type === 'lookup' ? change.reference : undefined,
        );
        outcome = response ? 'passed' : 'failed';
        if (response && 'reference' in response) result = response;
      }
    }
    const state = await run(req, outcome);
    if (change.type === 'simulate')
      result = clientLookupResult.parse({
        kind: change.kind,
        reference: change.kind === 'booking' ? 'DEMO-B01' : 'DEMO-P01',
        status: change.kind === 'booking' ? 'confirmed' : 'settled',
      });
    return {
      ...state,
      connectors: state.connectors.map((c) => ({ ...c, configured: !!providers[c.kind] })),
      result,
      notice:
        outcome === 'failed'
          ? 'Connection failed. Check the registered endpoint and credentials.'
          : outcome === 'passed'
            ? 'Connection verified.'
            : undefined,
    };
  }
  async portal(ctx: AuthenticatedRequestContext) {
    return this.db.runInTenantTransaction(toDatabaseTenantScope(ctx), async (tx) => {
      const [row] = await tx.$queryRaw<{ result: unknown }[]>(
        Prisma.sql`SELECT platform.subscriber_portal(${ctx.externalSubject}) AS result`,
      );
      return row?.result;
    });
  }
  async verifyOwner(subject: string, email: string) {
    const key = this.config.supabaseServiceRoleKey;
    if (
      !localSupabaseSubscribers ||
      !key?.startsWith('sb_secret_') ||
      !z.uuid().safeParse(subject).success
    )
      return false;
    try {
      const response = await fetch(
        'https://puwoukgphqxbwalfsseq.supabase.co/auth/v1/admin/users/' + subject,
        {
          headers: { apikey: key },
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!response.ok) return false;
      const owner = z
        .object({ id: z.uuid(), email: z.email(), email_confirmed_at: z.string().min(1) })
        .parse(await response.json());
      return owner.id === subject && owner.email.toLowerCase() === email.toLowerCase();
    } catch {
      return false;
    }
  }
  async recoverOwner(email: string) {
    const key = process.env.SUPABASE_PUBLISHABLE_KEY;
    if (!localSupabaseSubscribers || !key?.startsWith('sb_publishable_'))
      subscriptionError('Email recovery unavailable.', 503);
    const url = new URL('https://puwoukgphqxbwalfsseq.supabase.co/auth/v1/recover');
    url.searchParams.set('redirect_to', 'http://127.0.0.1:54877/reset-password');
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { apikey: key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
      });
      if (response.ok) return { status: 'accepted' as const, recipient: email };
      if (response.status === 429)
        return { status: 'failed' as const, reason: 'rate-limit' as const };
      if (response.status < 500)
        return { status: 'failed' as const, reason: 'unavailable' as const };
    } catch {
      /* Do not retry an uncertain email send. */
    }
    return { status: 'unknown' as const };
  }
  inviteByEmail(email: string) {
    const key = this.config.supabaseServiceRoleKey;
    if (!localSupabaseSubscribers || !key?.startsWith('sb_secret_'))
      subscriptionError('Supabase email is unavailable.', 503);
    return sendSupabaseInvite(key, email);
  }
  send(message: Parameters<typeof deliverInvitation>[1]) {
    if (this.privateMail) return this.sendStaging(message);
    if (!this.settings) subscriptionError('Email delivery is not configured.', 503);
    return deliverInvitation(this.settings, message);
  }
  private async sendStaging(message: Parameters<typeof deliverInvitation>[1]) {
    const mailAuth = process.env.ERP_MAIL_AUTH;
    if (!mailAuth) return { status: 'failed' as const, reason: 'unavailable' as const };
    try {
      const result = await fetch('http://seritrip-private-edge-gate-1:8108/MY/invite', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + mailAuth,
        },
        body: JSON.stringify(message),
        redirect: 'error',
        signal: AbortSignal.timeout(6500),
      });
      if (result.status === 403) return { status: 'failed' as const, reason: 'team-only' as const };
      if (
        result.ok &&
        z.object({ accepted: z.literal(true) }).safeParse(await result.json()).success
      )
        return { status: 'accepted' as const, recipient: message.recipient };
    } catch {
      /* Unknown submission. Do not repeat. */
    }
    return { status: 'unknown' as const };
  }
  async execute(
    ctx: AuthenticatedRequestContext,
    req?: SubscriptionRequest | DeliveryEvent,
    subject?: string,
  ) {
    const command = JSON.stringify(req?.command ?? { action: 'list' });
    const hash = createHash('sha256').update(command).digest('hex');
    const projection = Prisma.sql`platform.subscription_console(
      ${ctx.externalSubject},${ctx.mfaLevel},${req?.requestId ?? null}::uuid,
      ${hash},${command}::jsonb,${subject ?? null}::uuid)`;
    const execute = () =>
      this.db.runInTenantTransaction(toDatabaseTenantScope(ctx), async (tx) => {
        if (req?.command.action === 'browse') {
          // Reuse PostgreSQL's parameterised plans for the large console projection,
          // never policy decisions or rows. The setting expires with this transaction.
          // Evaluate the installation check before calling the console in one trip.
          const enabled = editionRehearsal
            ? Prisma.sql`platform.edition_rehearsal_enabled(${ctx.externalSubject}::text,${ctx.mfaLevel}::text)`
            : Prisma.sql`true`;
          const [row] = await tx.$queryRaw<{ enabled: boolean; result: Result }[]>(Prisma.sql`
          WITH options AS MATERIALIZED (
            SELECT ${enabled} AS enabled, set_config('plan_cache_mode','force_generic_plan',true)
          )
          SELECT enabled, CASE WHEN enabled IS TRUE THEN ${projection} END AS result FROM options`);
          if (row?.enabled !== true) subscriptionError('Operator access unavailable.', 403);
          return row.result;
        }
        if (editionRehearsal) {
          const [profile] = await tx.$queryRaw<{ enabled: boolean }[]>(
            Prisma.sql`SELECT platform.edition_rehearsal_enabled(${ctx.externalSubject}::text,${ctx.mfaLevel}::text) AS enabled`,
          );
          if (profile?.enabled !== true) subscriptionError('Operator access unavailable.', 403);
        }
        const [row] = await tx.$queryRaw<{ result: Result }[]>(
          Prisma.sql`SELECT ${projection} AS result`,
        );
        if (!row) subscriptionError('Subscription service did not respond.', 503);
        return row.result;
      });
    // A console refresh opens several views together. Share the existing read
    // budget with scope lookup, before checkout, and always read fresh rows.
    if (req?.command.action === 'browse') return this.db.lookups.run(ctx.externalSubject, execute);
    return execute();
  }
  async invite(login: string, subject?: string) {
    const key = this.config.supabaseServiceRoleKey;
    const url = this.config.supabaseUrl;
    if (
      !key ||
      !url ||
      (!this.settings &&
        (url !== (editionRehearsal ? rehearsalIdentity : 'https://127.0.0.1:54877') ||
          this.config.nodeEnv !== 'development'))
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
