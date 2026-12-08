import { SetMetadata } from '@nestjs/common';
import type { ActiveDatabaseScopeTier } from '@erp/contracts';
import type { PermissionCode } from '@erp/permissions';

export const IS_PUBLIC_KEY = 'erp:is_public';
export const ALLOW_UNSCOPED_AUTH_KEY = 'erp:allow_unscoped_auth';
export const ALLOW_PROVISIONING_AUTH_KEY = 'erp:allow_provisioning_auth';
export const REQUIRED_PERMISSION_KEY = 'erp:required_permission';
export const REQUIRED_MIN_SCOPE_KEY = 'erp:required_min_scope';
export const REQUIRE_MFA_KEY = 'erp:require_mfa';

/**
 * Explicitly marks a narrowly approved infrastructure endpoint (e.g. /health/live, /health/ready)
 * as unauthenticated. NEVER attach to business endpoints.
 */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_KEY, true);

/**
 * Allows an authenticated active application user to call workspace discovery endpoints
 * (e.g. GET /api/v1/me, GET /api/v1/me/tenants) before selecting a tenant/company/branch.
 */
export const AllowUnscopedAuth = (): MethodDecorator & ClassDecorator =>
  SetMetadata(ALLOW_UNSCOPED_AUTH_KEY, true);

/**
 * Allows a cryptographically verified external JWT whose subject does not yet exist in
 * `platform.users` to execute single-use invitation acceptance (`POST /api/v1/invitations/accept`).
 */
export const AllowProvisioningAuth = (): MethodDecorator & ClassDecorator =>
  SetMetadata(ALLOW_PROVISIONING_AUTH_KEY, true);

/**
 * Declares the mandatory permission code required to invoke a protected business endpoint.
 * All non-public, non-unscoped endpoints DENY BY DEFAULT without this declaration.
 */
export const RequirePermission = (permission: PermissionCode): MethodDecorator =>
  SetMetadata(REQUIRED_PERMISSION_KEY, permission);

/**
 * Declares the minimum active organisational scope tier required for the endpoint.
 */
export const RequireMinScope = (scope: ActiveDatabaseScopeTier): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_MIN_SCOPE_KEY, scope);

/**
 * Explicitly enforces verified MFA assurance (`aal2`) on sensitive endpoints.
 */
export const RequireMfa = (): MethodDecorator => SetMetadata(REQUIRE_MFA_KEY, true);

/** The authenticated use case enforces operation-specific assurance after input validation. */
export const CheckMfaInUseCase = (): MethodDecorator => SetMetadata(REQUIRE_MFA_KEY, false);
