import { Injectable } from '@nestjs/common';
import type { DependencyCheckResult, SupabaseAuthConfigContract } from '@erp/contracts';
import { ApiConfigService } from '../../config/api-config.service';

/**
 * Supabase Auth configuration contract (ADR-012, MED-01, Phase 03 Section 9).
 * Uses trusted server configuration ONLY — never trusts token-provided JWKS URLs.
 * Honestly reports 'configured' (never 'up') from static configuration checks.
 */
@Injectable()
export class SupabaseAuthConfigService {
  private readonly contract: SupabaseAuthConfigContract;

  constructor(config: ApiConfigService) {
    const supabaseUrl = config.supabaseUrl;
    const issuer = config.supabaseAuthIssuer;
    const jwksUrl =
      config.supabaseAuthJwksUrl ??
      (supabaseUrl ? new URL('/auth/v1/.well-known/jwks.json', supabaseUrl).toString() : undefined);

    this.contract = {
      supabaseUrl,
      issuer,
      audience: config.supabaseAuthAudience,
      jwksUrl,
      allowedAlgorithms: ['ES256', 'RS256'],
      jwksTimeoutMs: config.supabaseAuthJwksTimeoutMs,
      clockToleranceSec: config.supabaseAuthClockToleranceSec,
      mfaEnforcementMode: config.mfaEnforcementMode,
      isConfigured: Boolean(jwksUrl && issuer),
    };
  }

  getContract(): SupabaseAuthConfigContract {
    return this.contract;
  }

  getReadinessStatus(): DependencyCheckResult {
    if (!this.contract.isConfigured) {
      return {
        status: 'unconfigured',
        required: false,
        detail:
          'Supabase Auth JWKS/issuer configuration pending; protected routes fail closed (401).',
      };
    }

    return {
      status: 'configured',
      required: false,
      detail:
        'Supabase Auth JWKS verifier active (ES256/RS256); hosted Supabase Auth readiness requires live Phase 03A smoke test.',
    };
  }
}
