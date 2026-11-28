import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { DependencyCheckResult } from '@erp/contracts';
import { initializeTelemetry, type TelemetryRuntimeHandle } from '@erp/observability';
import { ApiConfigService } from '../../config/api-config.service';

@Injectable()
export class TelemetryLifecycleService implements OnModuleDestroy {
  private readonly logger = new Logger(TelemetryLifecycleService.name);
  private readonly handle: TelemetryRuntimeHandle;

  constructor(config: ApiConfigService) {
    this.handle = initializeTelemetry({
      serviceName: config.otelServiceName,
      otlpEndpoint: config.otelEndpoint,
    });

    if (this.handle.enabled) {
      this.logger.log(`OpenTelemetry OTLP exporter initialised for ${this.handle.serviceName}`);
    } else {
      this.logger.log('OpenTelemetry exporter inactive (OTEL_EXPORTER_OTLP_ENDPOINT not set)');
    }
  }

  getReadinessStatus(): DependencyCheckResult {
    return this.handle.getHealthCheck();
  }

  async onModuleDestroy(): Promise<void> {
    await this.handle.shutdown();
  }
}
