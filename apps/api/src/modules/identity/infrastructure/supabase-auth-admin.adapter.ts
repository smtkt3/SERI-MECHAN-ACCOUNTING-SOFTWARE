import { Injectable, Logger } from '@nestjs/common';
import type { VerifiedJwtIdentity } from '@erp/contracts';
import { DomainRuleViolationError } from '../../../common/errors/domain.exception';
import { ApiConfigService } from '../../../config/api-config.service';
import type {
  AuthoritativeEmailOwnershipResult,
  AuthoritativeIdentityVerifierPort,
  CapturedInvitationEmail,
  InvitationDeliveryOutcome,
  InvitationDeliveryPort,
} from '../application/identity-repository.port';
import { LocalInvitationEmailAdapter } from './local-invitation-email.adapter';

interface SupabaseAdminUserResponse {
  readonly id?: string;
  readonly email?: string | null;
  readonly email_confirmed_at?: string | null;
  readonly banned_until?: string | null;
}

/**
 * Authoritative Supabase Auth Admin & Invitation Delivery Adapter (Phase 03A Sections 8 & 21).
 *
 * Security Guarantees:
 * - Uses server-side `SUPABASE_SERVICE_ROLE_KEY` strictly on backend requests; NEVER exposed to clients or logged.
 * - Never claims single-transaction atomicity between Supabase Auth HTTP API and PostgreSQL; uses explicit
 *   reconciliation states (`provider_pending` -> `provider_sent` | `provider_existing_user` | `provider_failed`).
 * - Prohibits `local_capture` mode in staging/production (enforced by `@erp/config` AND here).
 * - Never auto-confirms invited accounts (`email_confirm` is NEVER set to `true` by invitations).
 * - Authoritatively verifies live `email_confirmed_at` and current email ownership via Supabase Auth Admin API
 *   whenever `SUPABASE_SERVICE_ROLE_KEY` is configured; in offline/local tests requires explicit `email_verified === true`.
 */
@Injectable()
export class SupabaseAuthAdminAdapter
  implements AuthoritativeIdentityVerifierPort, InvitationDeliveryPort
{
  private readonly logger = new Logger(SupabaseAuthAdminAdapter.name);
  private readonly requestTimeoutMs = 5_000;

  constructor(
    private readonly config: ApiConfigService,
    private readonly localCapture: LocalInvitationEmailAdapter,
  ) {}

  async sendRecovery(email: string, origin: string) {
    if (!this.config.corsAllowedOrigins.includes(origin))
      throw new DomainRuleViolationError({
        statusCode: 400,
        slug: 'recovery-origin',
        code: 'INVALID_RECOVERY_ORIGIN',
        message: 'The recovery URL must belong to the configured workspace.',
      });
    const provider = this.config.supabaseUrl;
    const key = this.config.supabaseServiceRoleKey;
    const local =
      this.config.nodeEnv === 'test' &&
      provider &&
      new URL(provider).hostname === '127.0.0.1' &&
      new URL(origin).hostname === '127.0.0.1';
    if (provider && (key || local)) {
      const url = new URL('/auth/v1/recover', provider);
      url.searchParams.set('redirect_to', origin + '/reset-password');
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', ...(key ? { apikey: key } : {}) },
        body: JSON.stringify({ email }),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
      await response.body?.cancel();
      if (response.ok) return;
      if (response.status === 429)
        throw new DomainRuleViolationError({
          statusCode: 429,
          slug: 'recovery-rate-limit',
          code: 'RECOVERY_RATE_LIMIT',
          message: 'A recovery email was recently requested. Try again later.',
        });
    }
    throw new DomainRuleViolationError({
      statusCode: 503,
      slug: 'recovery-unavailable',
      code: 'RECOVERY_UNAVAILABLE',
      message: 'The identity provider could not accept the recovery email.',
    });
  }

  private hasAdminCredentials(): boolean {
    return Boolean(this.config.supabaseUrl && this.config.supabaseServiceRoleKey);
  }

  async verifyEmailOwnership(
    verifiedJwt: VerifiedJwtIdentity,
  ): Promise<AuthoritativeEmailOwnershipResult> {
    // 1. Hosted Supabase Authoritative Verification (when server-side service role key is configured)
    if (this.hasAdminCredentials()) {
      const baseUrl = this.config.supabaseUrl;
      const serviceKey = this.config.supabaseServiceRoleKey;
      if (!baseUrl || !serviceKey) {
        return {
          verified: false,
          email: null,
          source: 'supabase_admin_api',
          reasonCode: 'PROVIDER_VERIFICATION_UNAVAILABLE',
        };
      }

      const endpoint = new URL(
        `/auth/v1/admin/users/${encodeURIComponent(verifiedJwt.authUserId)}`,
        baseUrl,
      ).toString();

      try {
        const resp = await fetch(endpoint, {
          method: 'GET',
          headers: {
            apikey: serviceKey,
            authorization: `Bearer ${serviceKey}`,
            accept: 'application/json',
          },
          signal: AbortSignal.timeout(this.requestTimeoutMs),
        });

        if (resp.status === 404) {
          return {
            verified: false,
            email: null,
            source: 'supabase_admin_api',
            reasonCode: 'PROVIDER_USER_NOT_FOUND',
          };
        }

        if (!resp.ok) {
          this.logger.warn(
            { statusCode: resp.status },
            'Supabase Auth Admin authoritative user lookup returned non-OK status',
          );
          return {
            verified: false,
            email: null,
            source: 'supabase_admin_api',
            reasonCode: 'PROVIDER_VERIFICATION_UNAVAILABLE',
          };
        }

        const user = (await resp.json()) as SupabaseAdminUserResponse;
        if (user.banned_until && new Date(user.banned_until).getTime() > Date.now()) {
          return {
            verified: false,
            email: null,
            source: 'supabase_admin_api',
            reasonCode: 'PROVIDER_USER_BANNED',
          };
        }

        const authoritativeEmail =
          typeof user.email === 'string' && user.email.trim().length > 0
            ? user.email.trim().toLowerCase()
            : null;

        const isConfirmed =
          typeof user.email_confirmed_at === 'string' && user.email_confirmed_at.trim().length > 0;

        if (!authoritativeEmail || !isConfirmed) {
          return {
            verified: false,
            email: authoritativeEmail,
            source: 'supabase_admin_api',
            reasonCode: 'EMAIL_NOT_VERIFIED',
          };
        }

        // Catch email-change drift between JWT issuance and authoritative Supabase identity
        if (verifiedJwt.email && authoritativeEmail !== verifiedJwt.email.toLowerCase()) {
          return {
            verified: false,
            email: authoritativeEmail,
            source: 'supabase_admin_api',
            reasonCode: 'EMAIL_CHANGED_SINCE_TOKEN',
          };
        }

        return {
          verified: true,
          email: authoritativeEmail,
          source: 'supabase_admin_api',
        };
      } catch (error) {
        this.logger.warn(
          { errorMessage: error instanceof Error ? error.message : String(error) },
          'Authoritative Supabase Auth Admin user lookup failed safely (fail closed)',
        );
        return {
          verified: false,
          email: null,
          source: 'supabase_admin_api',
          reasonCode: 'PROVIDER_VERIFICATION_UNAVAILABLE',
        };
      }
    }

    // 2. Local / Offline Deterministic Mode: strictly require cryptographically signed `email_verified === true`
    if (!verifiedJwt.email || !verifiedJwt.emailVerified) {
      return {
        verified: false,
        email: verifiedJwt.email ?? null,
        source: 'verified_jwt_claim',
        reasonCode: 'EMAIL_NOT_VERIFIED',
      };
    }

    return {
      verified: true,
      email: verifiedJwt.email.toLowerCase(),
      source: 'verified_jwt_claim',
    };
  }

  async deliverInvitation(message: CapturedInvitationEmail): Promise<InvitationDeliveryOutcome> {
    if (this.config.invitationDeliveryMode === 'local_capture') {
      if (this.config.isHardenedEnv) {
        throw new DomainRuleViolationError({
          statusCode: 503,
          slug: 'invitation-provider-misconfigured',
          code: 'INVITATION_PROVIDER_MISCONFIGURED',
          message: 'Local invitation capture fixture cannot run in staging or production.',
        });
      }
      return this.localCapture.deliverInvitation(message);
    }

    // Hosted Supabase Auth Admin invitation dispatch (Section 21)
    const baseUrl = this.config.supabaseUrl;
    const serviceKey = this.config.supabaseServiceRoleKey;
    if (!baseUrl || !serviceKey) {
      return {
        providerSyncStatus: 'provider_failed',
        detail: 'SUPABASE_URL or server-side SUPABASE_SERVICE_ROLE_KEY is not configured.',
      };
    }

    const inviteUrl = new URL('/auth/v1/invite', baseUrl).toString();

    try {
      const resp = await fetch(inviteUrl, {
        method: 'POST',
        headers: {
          apikey: serviceKey,
          authorization: `Bearer ${serviceKey}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        // Never leak ERP rawToken into Supabase user_metadata or logs!
        // Invite link confirms email via Supabase Auth; ERP single-use token binds role/tenant scope.
        body: JSON.stringify({
          email: message.email,
          data: {
            erp_invitation_id: message.invitationId,
          },
        }),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });

      if (resp.ok) {
        const payload = (await resp.json()) as { id?: string };
        return {
          providerSyncStatus: 'provider_sent',
          externalProviderUserId: payload.id,
        };
      }

      // If the user already exists in Supabase Auth, Supabase returns 422 ("already been registered").
      // Do NOT create a duplicate user; record explicit reconciliation state so the existing verified
      // user can accept the ERP invitation cleanly with their existing confirmed Supabase account.
      const errorText = await resp.text().catch(() => '');
      if (resp.status === 422 && /already.*registered|already.*exists/i.test(errorText)) {
        return {
          providerSyncStatus: 'provider_existing_user',
          detail: 'Supabase Auth identity already exists; awaiting ERP invitation acceptance.',
        };
      }

      this.logger.warn(
        { statusCode: resp.status, invitationId: message.invitationId },
        'Hosted Supabase Auth invitation dispatch returned non-OK status',
      );
      return {
        providerSyncStatus: 'provider_failed',
        detail: `Supabase Auth invite endpoint returned HTTP ${String(resp.status)}.`,
      };
    } catch (error) {
      this.logger.warn(
        {
          invitationId: message.invitationId,
          errorMessage: error instanceof Error ? error.message : String(error),
        },
        'Hosted Supabase Auth invitation dispatch failed (reconciliation required)',
      );
      return {
        providerSyncStatus: 'provider_failed',
        detail: 'Network or timeout error calling Supabase Auth invite endpoint.',
      };
    }
  }

  getCapturedInvitations(): readonly CapturedInvitationEmail[] {
    return this.localCapture.getCapturedInvitations();
  }

  clearCaptured(): void {
    this.localCapture.clearCaptured();
  }
}
