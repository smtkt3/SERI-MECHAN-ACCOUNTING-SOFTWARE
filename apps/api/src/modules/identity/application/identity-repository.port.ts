import type {
  AccessRevision,
  AccessUpdate,
  BranchAccessUpdate,
  BranchAccessDirectory,
  AssignRoleRequest,
  CompanyUserAccess,
  CreateRoleRequest,
  GrantMembershipRequest,
  InvitationDto,
  OffsetPaginatedResult,
  PermissionDto,
  RoleAssignmentDto,
  RoleDto,
  UpdateRoleRequest,
  UserSummaryDto,
  VerifiedJwtIdentity,
} from '@erp/contracts';
import type { AuthenticatedRequestContext } from '../../../core/tenancy/authenticated-context';

export const IDENTITY_REPOSITORY = Symbol('IDENTITY_REPOSITORY');
export const INVITATION_DELIVERY_PORT = Symbol('INVITATION_DELIVERY_PORT');
export const AUTHORITATIVE_IDENTITY_VERIFIER = Symbol('AUTHORITATIVE_IDENTITY_VERIFIER');

export type InvitationProviderSyncStatus =
  | 'local_captured'
  | 'provider_pending'
  | 'provider_sent'
  | 'provider_existing_user'
  | 'provider_failed';

export interface CapturedInvitationEmail {
  readonly invitationId: string;
  readonly tenantId: string;
  readonly email: string;
  readonly rawToken: string;
  readonly expiresAt: string;
  readonly capturedAt: string;
}

export interface InvitationDeliveryOutcome {
  readonly providerSyncStatus: InvitationProviderSyncStatus;
  readonly externalProviderUserId?: string;
  readonly detail?: string;
}

export const STAFF_RECOVERY = Symbol('STAFF_RECOVERY');
export interface StaffRecoveryPort {
  sendRecovery(email: string, origin: string): Promise<void>;
}

export interface InvitationDeliveryPort {
  deliverInvitation(message: CapturedInvitationEmail): Promise<InvitationDeliveryOutcome>;
  getCapturedInvitations(): readonly CapturedInvitationEmail[];
  clearCaptured(): void;
}

export interface AuthoritativeEmailOwnershipResult {
  readonly verified: boolean;
  readonly email: string | null;
  readonly source: 'supabase_admin_api' | 'verified_jwt_claim';
  readonly reasonCode?:
    | 'EMAIL_NOT_VERIFIED'
    | 'EMAIL_CHANGED_SINCE_TOKEN'
    | 'PROVIDER_USER_NOT_FOUND'
    | 'PROVIDER_USER_BANNED'
    | 'PROVIDER_VERIFICATION_UNAVAILABLE';
}

export interface AuthoritativeIdentityVerifierPort {
  verifyEmailOwnership(
    verifiedJwt: VerifiedJwtIdentity,
  ): Promise<AuthoritativeEmailOwnershipResult>;
}

export interface RoleDetailRecord {
  readonly id: string;
  readonly tenantId: string | null;
  readonly code: string;
  readonly name: string;
  readonly description: string | null;
  readonly scopeLevel: 'platform' | 'tenant' | 'company' | 'branch';
  readonly isSystem: boolean;
  readonly status: 'active' | 'inactive';
  readonly version: number;
  readonly permissions: readonly string[];
}

export interface AcceptedInvitationResult {
  readonly invitationId: string;
  readonly userId: string;
  readonly tenantId: string;
  readonly companyId: string | null;
  readonly branchId: string | null;
  readonly roleId: string;
  readonly scopeLevel: 'platform' | 'tenant' | 'company' | 'branch';
  readonly status: 'accepted';
}

export interface GlobalUserStatusResult {
  readonly id: string;
  readonly displayName: string;
  readonly primaryEmail: string | null;
  readonly locale: string;
  readonly timezone: string;
  readonly status: 'invited' | 'active' | 'suspended' | 'deactivated';
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface IdentityRepositoryPort {
  companyBranchOptions(ctx: AuthenticatedRequestContext): Promise<{
    items: {
      tenantId: string;
      companyId: string;
      id: string;
      code: string;
      name: string;
      status: string;
    }[];
  }>;
  branchAccess(
    ctx: AuthenticatedRequestContext,
    input?: BranchAccessUpdate,
  ): Promise<BranchAccessDirectory>;
  sectionAccess(
    ctx: AuthenticatedRequestContext,
    userId?: string,
    input?: AccessUpdate,
  ): Promise<{ items: AccessRevision[] }>;
  listUsers(
    ctx: AuthenticatedRequestContext,
    page: number,
    limit: number,
  ): Promise<OffsetPaginatedResult<UserSummaryDto>>;
  findUserById(ctx: AuthenticatedRequestContext, userId: string): Promise<UserSummaryDto | null>;
  findCompanyUserAccess(
    ctx: AuthenticatedRequestContext,
    userId: string,
  ): Promise<CompanyUserAccess | null>;

  /**
   * Tenant-scoped suspension/activation (mutates `platform.tenant_memberships.status` ONLY,
   * serialized with tenant row lock + live actor re-verification + last-admin guard).
   */
  updateTenantMembershipStatus(
    ctx: AuthenticatedRequestContext,
    targetUserId: string,
    nextStatus: 'active' | 'suspended',
    reason: string,
  ): Promise<UserSummaryDto>;

  /**
   * Global platform-level user suspension/activation (restricted strictly to active
   * `isPlatformAdmin === true` actors through controlled infrastructure persistence).
   */
  updateGlobalUserStatus(
    ctx: AuthenticatedRequestContext,
    targetUserId: string,
    nextStatus: 'active' | 'suspended',
    reason: string,
  ): Promise<GlobalUserStatusResult>;

  grantMembership(
    ctx: AuthenticatedRequestContext,
    input: GrantMembershipRequest,
  ): Promise<{ membershipId: string; scopeLevel: 'company' | 'branch'; status: string }>;
  revokeTenantMembership(
    ctx: AuthenticatedRequestContext,
    membershipId: string,
    reason: string,
  ): Promise<{ membershipId: string; scopeLevel: 'tenant'; status: string }>;
  revokeCompanyMembership(
    ctx: AuthenticatedRequestContext,
    membershipId: string,
    reason: string,
  ): Promise<{ membershipId: string; scopeLevel: 'company'; status: string }>;
  revokeBranchMembership(
    ctx: AuthenticatedRequestContext,
    membershipId: string,
    reason: string,
  ): Promise<{ membershipId: string; scopeLevel: 'branch'; status: string }>;

  listPermissions(ctx: AuthenticatedRequestContext): Promise<readonly PermissionDto[]>;
  listRoles(ctx: AuthenticatedRequestContext): Promise<readonly RoleDto[]>;
  findRoleById(ctx: AuthenticatedRequestContext, roleId: string): Promise<RoleDetailRecord | null>;
  createRole(ctx: AuthenticatedRequestContext, input: CreateRoleRequest): Promise<RoleDto>;
  updateRole(
    ctx: AuthenticatedRequestContext,
    roleId: string,
    input: UpdateRoleRequest,
  ): Promise<RoleDto>;

  assignRole(
    ctx: AuthenticatedRequestContext,
    input: AssignRoleRequest,
  ): Promise<RoleAssignmentDto>;
  revokeRoleAssignment(
    ctx: AuthenticatedRequestContext,
    assignmentId: string,
    reason: string,
  ): Promise<RoleAssignmentDto>;

  createInvitation(
    ctx: AuthenticatedRequestContext,
    params: {
      readonly email: string;
      readonly roleId: string;
      readonly scopeLevel: 'tenant' | 'company' | 'branch';
      readonly companyId: string | null;
      readonly branchId: string | null;
      readonly tokenHash: string;
      readonly expiresAt: Date;
      readonly initialProviderSyncStatus: InvitationProviderSyncStatus;
    },
  ): Promise<InvitationDto>;
  updateInvitationProviderSyncStatus(
    ctx: AuthenticatedRequestContext,
    invitationId: string,
    providerSyncStatus: InvitationProviderSyncStatus,
    detail?: string,
  ): Promise<InvitationDto>;
  listInvitations(
    ctx: AuthenticatedRequestContext,
    page: number,
    limit: number,
  ): Promise<OffsetPaginatedResult<InvitationDto>>;
  cancelInvitation(ctx: AuthenticatedRequestContext, invitationId: string): Promise<InvitationDto>;
  acceptInvitationAtomically(params: {
    readonly tokenHash: string;
    readonly verifiedJwt: VerifiedJwtIdentity;
    readonly authoritativeEmail: string;
    readonly displayName?: string;
    readonly correlationId: string;
  }): Promise<AcceptedInvitationResult>;
}
