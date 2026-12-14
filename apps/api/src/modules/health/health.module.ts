import { Module } from '@nestjs/common';
import { DiagnosticsService, DIAGNOSTICS_STORE } from './application/diagnostics.service';
import { DiagnosticsController } from './presentation/diagnostics.controller';
import { PostgresDiagnosticsStore } from './infrastructure/postgres-diagnostics.store';
import { HealthService } from './application/health.service';
import { HealthController } from './presentation/health.controller';

@Module({
  controllers: [HealthController, DiagnosticsController],
  providers: [
    HealthService,
    DiagnosticsService,
    { provide: DIAGNOSTICS_STORE, useClass: PostgresDiagnosticsStore },
  ],
  exports: [HealthService],
})
export class HealthModule {}
