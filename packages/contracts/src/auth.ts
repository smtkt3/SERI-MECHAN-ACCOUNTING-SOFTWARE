/**
 * Authentication & Authorisation architectural contracts (ADR-012, Phase 03).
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

export type MfaAssuranceLevel = 'aal1' | 'aal2' | 'unknown';
export type AccessScopeTier = 'platform' | 'tenant' | 'company' | 'branch';
export type ActiveDatabaseScopeTier = 'tenant' | 'company' | 'branch';

export interface SupabaseAuthConfigContract {
  readonly supabaseUrl: string | undefined;
  readonly issuer: string | undefined;
  readonly audience: string;
  readonly jwksUrl: string | undefined;
  readonly allowedAlgorithms: readonly ('ES256' | 'RS256')[];
  readonly jwksTimeoutMs: number;
  readonly clockToleranceSec: number;
  readonly mfaEnforcementMode: 'enforced' | 'advisory';
  readonly isConfigured: boolean;
}

export interface VerifiedJwtIdentity {
  readonly provider: 'supabase';
  readonly authUserId: string;
  readonly email: string | undefined;
  readonly emailVerified: boolean;
  readonly sessionId: string | undefined;
  readonly issuer: string;
  readonly audience: string | readonly string[];
  readonly loginAtEpochSec?: number;
  readonly issuedAtEpochSec: number;
  readonly expiresAtEpochSec: number;
  readonly aal: MfaAssuranceLevel;
  readonly amrMethods: readonly string[];
}

export interface AuthenticatedRequestContextContract {
  readonly userId: string;
  readonly externalSubject: string;
  readonly provider: 'supabase';
  readonly displayName: string;
  readonly email: string | null;
  readonly isPlatformAdmin: boolean;
  readonly tenantId: string | null;
  readonly companyId: string | null;
  readonly branchId: string | null;
  readonly scopeLevel: ActiveDatabaseScopeTier | null;
  readonly roleCodes: readonly string[];
  readonly effectivePermissions: ReadonlySet<string>;
  readonly mfaLevel: MfaAssuranceLevel;
  readonly correlationId: string;
}

export interface JwtVerifierPort {
  verifyAccessToken(bearerToken: string): Promise<VerifiedJwtIdentity>;
}
