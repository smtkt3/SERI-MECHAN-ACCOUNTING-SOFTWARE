import { Module } from '@nestjs/common';
import { OrganisationManagementService } from './application/organisation-management.service';
import { PLATFORM_REPOSITORY } from './application/platform-repository.port';
import { PrismaPlatformRepository } from './infrastructure/prisma-platform.repository';
import { BranchesController } from './presentation/branches.controller';
import { CompaniesController } from './presentation/companies.controller';
import { DepartmentsController } from './presentation/departments.controller';
import { TenantsController } from './presentation/tenants.controller';

@Module({
  controllers: [TenantsController, CompaniesController, BranchesController, DepartmentsController],
  providers: [
    OrganisationManagementService,
    {
      provide: PLATFORM_REPOSITORY,
      useClass: PrismaPlatformRepository,
    },
  ],
  exports: [OrganisationManagementService],
})
export class PlatformModule {}
