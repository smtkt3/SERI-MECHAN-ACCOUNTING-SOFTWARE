import { Injectable } from '@nestjs/common';
import type { DependencyCheckResult, SupabaseAuthConfigContract } from '@erp/contracts';
import { ApiConfigService } from '../../config/api-config.service';

/**
 * Phase 01 Supabase Auth configuration foundation (ADR-012, MED-01).
 * Full JWKS JWT verification guards and live JWKS reachability probes belong to Phase 03 (IAM).
 * Honestly reports 'configured' (NEVER 'up') when only static env values are present.
 */
@Injectable()
export class SupabaseAuthConfigService {
  private readonly contract: SupabaseAuthConfigContract;

  constructor(config: ApiConfigService) {
    const supabaseUrl = config.supabaseUrl;
    const issuer = config.supabaseAuthIssuer;
    const jwksUrl = supabaseUrl
      ? new URL('/auth/v1/.well-known/jwks.json', supabaseUrl).toString()
      : undefined;

    this.contract = {
      supabaseUrl,
      issuer,
      audience: config.supabaseAuthAudience,
      jwksUrl,
      allowedAlgorithms: ['ES256', 'RS256'],
      isConfigured: Boolean(supabaseUrl && issuer),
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
        detail: 'Supabase Auth environment configuration pending (Phase 03 IAM enforcement).',
      };
    }

    return {
      status: 'configured',
      required: false,
      detail:
        'Supabase Auth environment values configured; live JWKS reachability verification activates in Phase 03.',
    };
  }
}
