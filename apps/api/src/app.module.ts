import { Module, type DynamicModule } from '@nestjs/common';
import type { AppEnvConfig } from '@erp/config';
import { createPinoLoggerOptions } from '@erp/observability';
import { LoggerModule } from 'nestjs-pino';
import { ApiConfigModule } from './config/api-config.module';
import { ApiConfigService } from './config/api-config.service';
import { CoreModule } from './core/core.module';
import { HealthModule } from './modules/health/health.module';

@Module({})
export class AppModule {
  static register(prevalidatedEnv?: AppEnvConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ApiConfigModule.forRoot(prevalidatedEnv),
        LoggerModule.forRootAsync({
          inject: [ApiConfigService],
          useFactory: (config: ApiConfigService) => ({
            pinoHttp: {
              ...createPinoLoggerOptions({
                serviceName: config.otelServiceName,
                environment: config.nodeEnv,
                level: config.raw.LOG_LEVEL,
                pretty: config.raw.LOG_PRETTY,
              }),
              // Request ID generation is unified at the Fastify adapter level (`genReqId`),
              // so `req.id`, `x-correlation-id`, and ALS `correlationId` always match (MED-05).
              autoLogging: config.nodeEnv !== 'test',
            },
          }),
        }),
        CoreModule,
        HealthModule,
      ],
    };
  }
}
