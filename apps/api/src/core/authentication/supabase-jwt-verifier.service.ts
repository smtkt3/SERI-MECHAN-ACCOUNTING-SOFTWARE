import { Injectable } from '@nestjs/common';
import type { JwtVerifierPort, MfaAssuranceLevel, VerifiedJwtIdentity } from '@erp/contracts';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { ApiConfigService } from '../../config/api-config.service';
import { SupabaseAuthConfigService } from '../auth/supabase-auth-config.service';

export class JwtVerificationError extends Error {
  readonly reasonCode: string;

  constructor(reasonCode: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'JwtVerificationError';
    this.reasonCode = reasonCode;
  }
}

function parseAalClaim(payload: JWTPayload): MfaAssuranceLevel {
  const raw = payload.aal;
  if (raw === 'aal2') {
    return 'aal2';
  }
  if (raw === 'aal1') {
    return 'aal1';
  }
  return 'unknown';
}

function parseAmrMethods(payload: JWTPayload): readonly string[] {
  const rawAmr = payload.amr;
  if (!Array.isArray(rawAmr)) {
    return [];
  }
  const methods: string[] = [];
  for (const item of rawAmr) {
    if (typeof item === 'string' && item.trim().length > 0) {
      methods.push(item.trim());
    } else if (
      item !== null &&
      typeof item === 'object' &&
      'method' in item &&
      typeof (item as { method?: unknown }).method === 'string'
    ) {
      methods.push((item as { method: string }).method);
    }
  }
  return methods;
}

/**
 * Cryptographic Supabase Auth JWT Verifier powered by `jose@6.2.18` (Phase 03 Section 9).
 *
 * Security Guarantees:
 * - Strictly asymmetric verification (`ES256`, `RS256`) — rejects `alg: none` and `HS256` confusion.
 * - Uses ONLY trusted server-configured JWKS URL & issuer (NEVER trusts token-supplied `jku`/`iss`).
 * - Enforces `iss`, `aud`, `exp`, `nbf`, and non-empty `sub`.
 * - Bounded HTTP timeout and key caching with safe `kid` key rotation.
 * - Extracts `aal` and `amr` strictly AFTER cryptographic signature verification succeeds.
 * - NEVER trusts editable `user_metadata` for roles or tenant permissions.
 * - NEVER logs raw access tokens.
 */
@Injectable()
export class SupabaseJwtVerifierService implements JwtVerifierPort {
  private readonly jwksResolver: ReturnType<typeof createRemoteJWKSet> | null;
  private readonly issuer: string | undefined;
  private readonly audience: string;
  private readonly clockToleranceSec: number;

  constructor(authConfig: SupabaseAuthConfigService, apiConfig: ApiConfigService) {
    const contract = authConfig.getContract();
    this.issuer = contract.issuer;
    this.audience = contract.audience;
    this.clockToleranceSec = contract.clockToleranceSec;

    if (contract.jwksUrl) {
      this.jwksResolver = createRemoteJWKSet(new URL(contract.jwksUrl), {
        timeoutDuration: contract.jwksTimeoutMs,
        cooldownDuration: apiConfig.nodeEnv === 'test' ? 50 : 10_000,
        cacheMaxAge: 300_000,
      });
    } else {
      this.jwksResolver = null;
    }
  }

  async verifyAccessToken(bearerToken: string): Promise<VerifiedJwtIdentity> {
    if (!this.jwksResolver || !this.issuer) {
      throw new JwtVerificationError(
        'AUTH_PROVIDER_UNCONFIGURED',
        'Authentication provider is not configured on this server.',
      );
    }

    const trimmed = bearerToken.trim();
    if (trimmed.length === 0 || trimmed.split('.').length !== 3) {
      throw new JwtVerificationError('TOKEN_MALFORMED', 'Access token format is invalid.');
    }

    try {
      const { payload } = await jwtVerify(trimmed, this.jwksResolver, {
        issuer: this.issuer,
        audience: this.audience,
        algorithms: ['ES256', 'RS256'],
        clockTolerance: this.clockToleranceSec,
      });

      const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
      if (sub.length === 0 || sub.length > 255) {
        throw new JwtVerificationError(
          'TOKEN_INVALID_SUBJECT',
          'Verified access token is missing a valid subject identifier.',
        );
      }

      if (typeof payload.exp !== 'number' || typeof payload.iat !== 'number') {
        throw new JwtVerificationError(
          'TOKEN_MISSING_TIMESTAMPS',
          'Verified access token is missing required timing claims.',
        );
      }

      const email =
        typeof payload.email === 'string' && payload.email.trim().length > 0
          ? payload.email.trim().toLowerCase()
          : undefined;
      const sessionId =
        typeof payload.session_id === 'string' && payload.session_id.trim().length > 0
          ? payload.session_id.trim()
          : undefined;

      const rawAud = payload.aud;
      const audience: string | readonly string[] = Array.isArray(rawAud)
        ? rawAud.filter((v): v is string => typeof v === 'string')
        : typeof rawAud === 'string'
          ? rawAud
          : this.audience;

      const signIns: number[] = [];
      if (Array.isArray(payload.amr))
        for (const entry of payload.amr as unknown[]) {
          if (
            entry &&
            typeof entry === 'object' &&
            'method' in entry &&
            entry.method === 'password' &&
            'timestamp' in entry &&
            typeof entry.timestamp === 'number' &&
            Number.isSafeInteger(entry.timestamp)
          )
            signIns.push(entry.timestamp);
        }
      return {
        loginAtEpochSec: signIns.length ? Math.min(...signIns) : 0,
        provider: 'supabase',
        authUserId: sub,
        email,
        // Strictly require explicit cryptographic `email_verified === true` claim (Phase 03A FINDING-02).
        // NEVER infer verified email ownership merely from the presence of an `email` string or user_metadata.
        emailVerified: payload.email_verified === true,
        sessionId,
        issuer: this.issuer,
        audience,
        issuedAtEpochSec: payload.iat,
        expiresAtEpochSec: payload.exp,
        aal: parseAalClaim(payload),
        amrMethods: parseAmrMethods(payload),
      };
    } catch (error) {
      if (error instanceof JwtVerificationError) {
        throw error;
      }
      const code =
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        typeof (error as { code?: unknown }).code === 'string'
          ? (error as { code: string }).code
          : 'TOKEN_VERIFICATION_FAILED';
      throw new JwtVerificationError(code, 'Access token cryptographic verification failed.', {
        cause: error,
      });
    }
  }
}
