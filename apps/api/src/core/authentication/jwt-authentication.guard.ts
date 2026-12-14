import { requestRoute } from '../../common/request-route';
import { Injectable, Logger, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DomainRuleViolationError } from '../../common/errors/domain.exception';
import { IS_PUBLIC_KEY } from '../authorization/decorators';
import { SecurityAuditWriterService } from '../security/security-audit-writer.service';
import type { AuthenticatedFastifyRequest } from '../tenancy/authenticated-context';
import { JwtVerificationError, SupabaseJwtVerifierService } from './supabase-jwt-verifier.service';

/**
 * Global Guard #1: Cryptographic JWT Authentication (Phase 03 Sections 9 & 17).
 * Enforces deny-by-default authentication across all routes unless explicitly annotated `@Public()`.
 */
@Injectable()
export class JwtAuthenticationGuard implements CanActivate {
  private readonly logger = new Logger(JwtAuthenticationGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly jwtVerifier: SupabaseJwtVerifierService,
    private readonly securityAudit: SecurityAuditWriterService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedFastifyRequest>();
    const rawAuth: unknown = request.headers.authorization;
    const rawHeader =
      typeof rawAuth === 'string'
        ? rawAuth
        : Array.isArray(rawAuth) && typeof rawAuth[0] === 'string'
          ? rawAuth[0]
          : undefined;

    if (!rawHeader?.toLowerCase().startsWith('bearer ')) {
      await this.securityAudit.recordStandalone({
        targetType: 'http_route',
        targetId: requestRoute(request),
        action: 'auth.jwt.rejected',
        outcome: 'denied',
        reason: 'MISSING_OR_MALFORMED_BEARER_HEADER',
        metadata: { method: request.method, path: requestRoute(request) },
      });
      throw new DomainRuleViolationError({
        statusCode: 401,
        slug: 'authentication-required',
        code: 'AUTHENTICATION_REQUIRED',
        message: 'A valid Bearer access token is required.',
      });
    }

    const token = rawHeader.slice(7).trim();
    try {
      const verified = await this.jwtVerifier.verifyAccessToken(token);
      request.verifiedJwt = verified;
      return true;
    } catch (error) {
      const reasonCode =
        error instanceof JwtVerificationError ? error.reasonCode : 'TOKEN_VERIFICATION_FAILED';
      this.logger.warn(
        { reasonCode, method: request.method, path: requestRoute(request) },
        'Rejected unverified or invalid Bearer JWT',
      );
      await this.securityAudit.recordStandalone({
        targetType: 'http_route',
        targetId: requestRoute(request),
        action: 'auth.jwt.rejected',
        outcome: 'denied',
        reason: reasonCode,
        metadata: { method: request.method, path: requestRoute(request) },
      });
      throw new DomainRuleViolationError({
        statusCode: 401,
        slug: 'invalid-access-token',
        code: reasonCode,
        message: 'Access token verification failed.',
      });
    }
  }
}
