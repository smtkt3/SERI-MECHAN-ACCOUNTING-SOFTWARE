import { Module } from '@nestjs/common';
import {
  IDENTITY_REPOSITORY,
  INVITATION_DELIVERY_PORT,
} from './application/identity-repository.port';
import { InvitationService } from './application/invitation.service';
import { RoleManagementService } from './application/role-management.service';
import { UserManagementService } from './application/user-management.service';
import { WorkspaceService } from './application/workspace.service';
import { LocalInvitationEmailAdapter } from './infrastructure/local-invitation-email.adapter';
import { PrismaIdentityRepository } from './infrastructure/prisma-identity.repository';
import { InvitationsController } from './presentation/invitations.controller';
import { MeController } from './presentation/me.controller';
import { MembershipsController } from './presentation/memberships.controller';
import { PermissionsController } from './presentation/permissions.controller';
import { RoleAssignmentsController } from './presentation/role-assignments.controller';
import { RolesController } from './presentation/roles.controller';
import { UsersController } from './presentation/users.controller';

@Module({
  controllers: [
    MeController,
    UsersController,
    MembershipsController,
    RolesController,
    PermissionsController,
    RoleAssignmentsController,
    InvitationsController,
  ],
  providers: [
    WorkspaceService,
    UserManagementService,
    RoleManagementService,
    InvitationService,
    LocalInvitationEmailAdapter,
    {
      provide: IDENTITY_REPOSITORY,
      useClass: PrismaIdentityRepository,
    },
    {
      provide: INVITATION_DELIVERY_PORT,
      useExisting: LocalInvitationEmailAdapter,
    },
  ],
  exports: [
    WorkspaceService,
    UserManagementService,
    RoleManagementService,
    InvitationService,
    LocalInvitationEmailAdapter,
  ],
})
export class IdentityModule {}
