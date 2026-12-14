import { WorkspaceAuthenticatorController } from './presentation/workspace-authenticator.controller';
import { Module } from '@nestjs/common';
import {
  AUTHORITATIVE_IDENTITY_VERIFIER,
  IDENTITY_REPOSITORY,
  STAFF_RECOVERY,
  INVITATION_DELIVERY_PORT,
} from './application/identity-repository.port';
import { InvitationService } from './application/invitation.service';
import { RoleManagementService } from './application/role-management.service';
import { UserManagementService } from './application/user-management.service';
import { WorkspaceService } from './application/workspace.service';
import {
  WORKSPACE_EVENT_REPOSITORY,
  WorkspaceEventService,
} from './application/workspace-event.service';
import { LocalInvitationEmailAdapter } from './infrastructure/local-invitation-email.adapter';
import { PrismaIdentityRepository } from './infrastructure/prisma-identity.repository';
import { PrismaWorkspaceEventRepository } from './infrastructure/prisma-workspace-event.repository';
import { SupabaseAuthAdminAdapter } from './infrastructure/supabase-auth-admin.adapter';
import { InvitationsController } from './presentation/invitations.controller';
import { MeController } from './presentation/me.controller';
import { MembershipsController } from './presentation/memberships.controller';
import { PermissionsController } from './presentation/permissions.controller';
import { PlatformUsersController } from './presentation/platform-users.controller';
import { RoleAssignmentsController } from './presentation/role-assignments.controller';
import { RolesController } from './presentation/roles.controller';
import { UsersController } from './presentation/users.controller';
import { WorkspaceEventsController } from './presentation/workspace-events.controller';

@Module({
  controllers: [
    WorkspaceAuthenticatorController,
    MeController,
    UsersController,
    PlatformUsersController,
    MembershipsController,
    RolesController,
    PermissionsController,
    RoleAssignmentsController,
    InvitationsController,
    WorkspaceEventsController,
  ],
  providers: [
    WorkspaceService,
    UserManagementService,
    RoleManagementService,
    InvitationService,
    WorkspaceEventService,
    { provide: WORKSPACE_EVENT_REPOSITORY, useClass: PrismaWorkspaceEventRepository },
    LocalInvitationEmailAdapter,
    SupabaseAuthAdminAdapter,
    { provide: STAFF_RECOVERY, useExisting: SupabaseAuthAdminAdapter },
    {
      provide: IDENTITY_REPOSITORY,
      useClass: PrismaIdentityRepository,
    },
    {
      provide: INVITATION_DELIVERY_PORT,
      useExisting: SupabaseAuthAdminAdapter,
    },
    {
      provide: AUTHORITATIVE_IDENTITY_VERIFIER,
      useExisting: SupabaseAuthAdminAdapter,
    },
  ],
  exports: [
    WorkspaceService,
    UserManagementService,
    RoleManagementService,
    InvitationService,
    LocalInvitationEmailAdapter,
    SupabaseAuthAdminAdapter,
  ],
})
export class IdentityModule {}
