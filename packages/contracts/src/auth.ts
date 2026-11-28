/**
 * Authentication & Authorisation architectural contracts (ADR-012).
 * Full runtime JWT verification and PostgreSQL membership/RBAC evaluation
 * are implemented in Phase 02 (Module 01: IAM).
 */

export const CANONICAL_ROLES = [
  'SALES_TICKETING',
  'CASHIER',
  'AR_AP_CLERK',
  'FINANCE_CONTROLLER',
  'TREASURY_DIRECTOR',
  'HR_PAYROLL',
  'EXTERNAL_AUDITOR',
  'PLATFORM_ADMIN',
] as const;

export type CanonicalRole = (typeof CANONICAL_ROLES)[number];

export interface SupabaseAuthConfigContract {
  readonly supabaseUrl: string | undefined;
  readonly issuer: string | undefined;
  readonly audience: string;
  readonly jwksUrl: string | undefined;
  readonly allowedAlgorithms: readonly ('ES256' | 'RS256')[];
  readonly isConfigured: boolean;
}

export interface VerifiedJwtIdentity {
  readonly authUserId: string;
  readonly email: string | undefined;
  readonly sessionId: string | undefined;
  readonly issuer: string;
  readonly audience: string | readonly string[];
  readonly issuedAtEpochSec: number;
  readonly expiresAtEpochSec: number;
  readonly amrMethods: readonly string[];
}

export interface AuthorisedTenantScope {
  readonly authUserId: string;
  readonly tenantId: string;
  readonly companyId: string;
  readonly branchIds: readonly string[];
  readonly roles: readonly CanonicalRole[];
  readonly permissions: ReadonlySet<string>;
  readonly isReadOnlyAuditor: boolean;
}

export interface JwtVerifierPort {
  verifyAccessToken(bearerToken: string): Promise<VerifiedJwtIdentity>;
}

export interface TenantMembershipResolverPort {
  resolveAuthorisedScope(params: {
    readonly authUserId: string;
    readonly requestedCompanyId?: string;
    readonly requestedBranchId?: string;
  }): Promise<AuthorisedTenantScope>;
}
