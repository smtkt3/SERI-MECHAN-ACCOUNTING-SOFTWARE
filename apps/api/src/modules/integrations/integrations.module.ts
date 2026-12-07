import { Module } from '@nestjs/common';
import {
  PORTAL_SETTINGS_REPOSITORY,
  PortalSettingsService,
} from './application/portal-settings.service';
import { PrismaPortalSettingsRepository } from './infrastructure/prisma-portal-settings.repository';
import { PortalSettingsController } from './presentation/portal-settings.controller';

import { BspController } from './presentation/bsp.controller';
import { BspEvidence } from './application/bsp.port';
import { BspRepository } from './infrastructure/bsp.repository';
import { BspStorage } from './infrastructure/bsp-storage';
@Module({
  controllers: [PortalSettingsController, BspController],
  providers: [
    BspStorage,
    { provide: BspEvidence, useClass: BspRepository },
    PortalSettingsService,
    { provide: PORTAL_SETTINGS_REPOSITORY, useClass: PrismaPortalSettingsRepository },
  ],
})
export class IntegrationsModule {}
