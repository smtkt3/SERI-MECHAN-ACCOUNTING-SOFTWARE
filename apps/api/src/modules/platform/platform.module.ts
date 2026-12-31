import { Module } from '@nestjs/common';
import { SubscriptionController } from './presentation/subscription.controller';
import { SubscriptionService, SUBSCRIPTIONS } from './application/subscription.service';
import { SubscriptionRepository } from './infrastructure/subscription.repository';
import { OrganisationManagementService } from './application/organisation-management.service';
import { PLATFORM_REPOSITORY } from './application/platform-repository.port';
import { PrismaPlatformRepository } from './infrastructure/prisma-platform.repository';
import { BranchesController } from './presentation/branches.controller';
import { CompaniesController, WorkspaceUsageController } from './presentation/companies.controller';
import { DepartmentsController } from './presentation/departments.controller';
import { TenantsController } from './presentation/tenants.controller';

import { subscriptionControllersEnabled as subscriptions } from '../../config/subscription-mode';
@Module({
  controllers: [
    TenantsController,
    CompaniesController,
    WorkspaceUsageController,
    BranchesController,
    DepartmentsController,
    ...(subscriptions ? [SubscriptionController] : []),
  ],
  providers: [
    ...(subscriptions
      ? [SubscriptionService, { provide: SUBSCRIPTIONS, useClass: SubscriptionRepository }]
      : []),
    OrganisationManagementService,
    {
      provide: PLATFORM_REPOSITORY,
      useClass: PrismaPlatformRepository,
    },
  ],
  exports: [OrganisationManagementService],
})
export class PlatformModule {}
