import { z } from 'zod';

const ROLE_CODE_REGEX = /^[a-z0-9][a-z0-9_-]{1,62}[a-z0-9]$/;
const PERMISSION_CODE_REGEX = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

// --- Current User Workspace (/api/v1/me*) ---
export const CurrentUserProfileDtoSchema = z.object({
  id: z.uuid(),
  displayName: z.string(),
  email: z.string().nullable(),
  locale: z.string(),
  timezone: z.string(),
  status: z.enum(['invited', 'active', 'suspended', 'deactivated']),
  mfaLevel: z.enum(['aal1', 'aal2', 'unknown']),
  activeScope: z.object({
    tenantId: z.uuid().nullable(),
    companyId: z.uuid().nullable(),
    branchId: z.uuid().nullable(),
    scopeLevel: z.enum(['tenant', 'company', 'branch']).nullable(),
  }),
});
export type CurrentUserProfileDto = z.infer<typeof CurrentUserProfileDtoSchema>;

// --- Users ---
export const UserSummaryDtoSchema = z.object({
  id: z.uuid(),
  displayName: z.string(),
  primaryEmail: z.string().nullable(),
  locale: z.string(),
  timezone: z.string(),
  status: z.enum(['invited', 'active', 'suspended', 'deactivated']),
  tenantMembershipStatus: z.enum(['invited', 'active', 'suspended', 'revoked']),
  version: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type UserSummaryDto = z.infer<typeof UserSummaryDtoSchema>;

export const UserStatusTransitionRequestSchema = z.object({
  reason: z.string().trim().min(5).max(500),
});
export type UserStatusTransitionRequest = z.infer<typeof UserStatusTransitionRequestSchema>;

// --- Roles & Permissions ---
export const PermissionDtoSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  module: z.string(),
  scopeLevel: z.enum(['platform', 'tenant', 'company', 'branch']),
  sensitivity: z.enum(['low', 'medium', 'high', 'critical']),
  requiresMfa: z.boolean(),
  requiresSod: z.boolean(),
  isImplemented: z.boolean(),
  description: z.string(),
});
export type PermissionDto = z.infer<typeof PermissionDtoSchema>;

export const RoleDtoSchema = z.object({
  id: z.uuid(),
  tenantId: z.uuid().nullable(),
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  scopeLevel: z.enum(['platform', 'tenant', 'company', 'branch']),
  isSystem: z.boolean(),
  status: z.enum(['active', 'inactive']),
  version: z.number().int().positive(),
  permissions: z.array(z.string()),
});
export type RoleDto = z.infer<typeof RoleDtoSchema>;

export const CreateRoleRequestSchema = z.object({
  code: z
    .string()
    .trim()
    .min(3)
    .max(64)
    .regex(ROLE_CODE_REGEX, 'Role code must be lowercase alphanumeric with "-" or "_".')
    .optional(),
  name: z.string().trim().min(2).max(150),
  description: z.string().trim().max(400).optional(),
  scopeLevel: z.enum(['tenant', 'company', 'branch']),
  permissionCodes: z
    .array(z.string().regex(PERMISSION_CODE_REGEX, 'Invalid permission identifier format.'))
    .min(1)
    .max(50),
});
export type CreateRoleRequest = z.infer<typeof CreateRoleRequestSchema>;

export const UpdateRoleRequestSchema = z
  .object({
    name: z.string().trim().min(2).max(150).optional(),
    description: z.string().trim().max(400).nullable().optional(),
    status: z.enum(['active', 'inactive']).optional(),
    permissionCodes: z
      .array(z.string().regex(PERMISSION_CODE_REGEX, 'Invalid permission identifier format.'))
      .min(1)
      .max(50)
      .optional(),
    version: z.number().int().positive(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.description !== undefined ||
      v.status !== undefined ||
      v.permissionCodes !== undefined,
    { error: 'At least one mutable role property must be supplied.' },
  );
export type UpdateRoleRequest = z.infer<typeof UpdateRoleRequestSchema>;

// --- Role Assignments ---
export const AssignRoleRequestSchema = z.object({
  userId: z.uuid(),
  roleId: z.uuid(),
  scopeLevel: z.enum(['tenant', 'company', 'branch']),
  companyId: z.uuid().optional(),
  branchId: z.uuid().optional(),
});
export type AssignRoleRequest = z.infer<typeof AssignRoleRequestSchema>;

export const RoleAssignmentDtoSchema = z.object({
  id: z.uuid(),
  tenantId: z.uuid(),
  userId: z.uuid(),
  roleId: z.uuid(),
  roleCode: z.string(),
  roleName: z.string(),
  scopeLevel: z.enum(['platform', 'tenant', 'company', 'branch']),
  companyId: z.uuid().nullable(),
  branchId: z.uuid().nullable(),
  status: z.enum(['active', 'revoked']),
  createdAt: z.iso.datetime(),
});
export type RoleAssignmentDto = z.infer<typeof RoleAssignmentDtoSchema>;

// --- Memberships ---
export const GrantMembershipRequestSchema = z.object({
  userId: z.uuid(),
  companyId: z.uuid(),
  branchId: z.uuid().optional(),
});
export type GrantMembershipRequest = z.infer<typeof GrantMembershipRequestSchema>;

// --- Invitations ---
export const CreateInvitationRequestSchema = z.object({
  email: z.email().max(320),
  roleId: z.uuid(),
  scopeLevel: z.enum(['tenant', 'company', 'branch']),
  companyId: z.uuid().optional(),
  branchId: z.uuid().optional(),
  expiresInHours: z.coerce.number().int().min(1).max(168).optional(),
});
export type CreateInvitationRequest = z.infer<typeof CreateInvitationRequestSchema>;

export const AcceptInvitationRequestSchema = z.object({
  token: z.string().trim().min(32).max(256),
  displayName: z.string().trim().min(2).max(200).optional(),
});
export type AcceptInvitationRequest = z.infer<typeof AcceptInvitationRequestSchema>;

export const InvitationDtoSchema = z.object({
  id: z.uuid(),
  tenantId: z.uuid(),
  companyId: z.uuid().nullable(),
  branchId: z.uuid().nullable(),
  roleId: z.uuid(),
  scopeLevel: z.enum(['platform', 'tenant', 'company', 'branch']),
  email: z.string(),
  status: z.enum(['pending', 'accepted', 'cancelled', 'expired']),
  providerSyncStatus: z.string(),
  expiresAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
});
export type InvitationDto = z.infer<typeof InvitationDtoSchema>;

// --- Security Audit Events ---
export const SecurityAuditEventDtoSchema = z.object({
  id: z.uuid(),
  tenantId: z.uuid().nullable(),
  companyId: z.uuid().nullable(),
  branchId: z.uuid().nullable(),
  actorUserId: z.uuid().nullable(),
  targetType: z.string(),
  targetId: z.string().nullable(),
  action: z.string(),
  outcome: z.enum(['success', 'denied', 'failure']),
  correlationId: z.string(),
  reason: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  occurredAt: z.iso.datetime(),
});
export type SecurityAuditEventDto = z.infer<typeof SecurityAuditEventDtoSchema>;

export const SecurityAuditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  action: z.string().trim().max(100).optional(),
  outcome: z.enum(['success', 'denied', 'failure']).optional(),
});
export type SecurityAuditQuery = z.infer<typeof SecurityAuditQuerySchema>;

export const workspaceAuthenticatorModeSchema = z.enum(['on', 'selected', 'off']);
export const workspaceAuthenticatorStateSchema = z.strictObject({
  localTransactionTest: z.literal(true).optional(),
  mode: workspaceAuthenticatorModeSchema,
  verifyDraftPeriods: z.boolean(),
  version: z.number().int().positive(),
  installationAdministrator: z.boolean(),
});
export const updateWorkspaceAuthenticatorSchema = z.strictObject({
  mode: workspaceAuthenticatorModeSchema,
  verifyDraftPeriods: z.boolean(),
  version: z.number().int().positive(),
  reason: z.string().trim().min(5).max(300),
});
export type WorkspaceAuthenticatorState = z.output<typeof workspaceAuthenticatorStateSchema>;
// A read-only capability from the scoped server session. The settings command
// cannot set this flag, and no downstream command accepts it as evidence.
export function transactionAssured(level: string, policy?: WorkspaceAuthenticatorState) {
  return (
    level === 'aal2' ||
    (level === 'aal1' && policy?.mode === 'off' && policy.localTransactionTest === true)
  );
}
export type UpdateWorkspaceAuthenticator = z.input<typeof updateWorkspaceAuthenticatorSchema>;
