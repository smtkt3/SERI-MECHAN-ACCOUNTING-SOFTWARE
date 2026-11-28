import type {
  AssignRoleRequest,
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

export interface CapturedInvitationEmail {
  readonly invitationId: string;
  readonly tenantId: string;
  readonly email: string;
  readonly rawToken: string;
  readonly expiresAt: string;
  readonly capturedAt: string;
}

export interface InvitationDeliveryPort {
  deliverLocalInvitation(message: CapturedInvitationEmail): Promise<void>;
  getCapturedInvitations(): readonly CapturedInvitationEmail[];
  clearCaptured(): void;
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

export interface IdentityRepositoryPort {
  listUsers(
    ctx: AuthenticatedRequestContext,
    page: number,
    limit: number,
  ): Promise<OffsetPaginatedResult<UserSummaryDto>>;
  findUserById(ctx: AuthenticatedRequestContext, userId: string): Promise<UserSummaryDto | null>;
  countOtherActiveTenantAdmins(
    ctx: AuthenticatedRequestContext,
    excludeUserId: string,
  ): Promise<number>;
  isUserActiveTenantAdmin(ctx: AuthenticatedRequestContext, userId: string): Promise<boolean>;
  updateUserStatus(
    ctx: AuthenticatedRequestContext,
    targetUserId: string,
    nextStatus: 'active' | 'suspended',
    reason: string,
  ): Promise<UserSummaryDto>;

  grantMembership(
    ctx: AuthenticatedRequestContext,
    input: GrantMembershipRequest,
  ): Promise<{ membershipId: string; scopeLevel: 'company' | 'branch'; status: string }>;
  revokeCompanyMembership(
    ctx: AuthenticatedRequestContext,
    membershipId: string,
    reason: string,
  ): Promise<{ membershipId: string; status: string }>;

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
    },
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
    readonly displayName?: string;
    readonly correlationId: string;
  }): Promise<AcceptedInvitationResult>;
}
