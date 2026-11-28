import { Module, type DynamicModule } from '@nestjs/common';
import { loadEnvConfig, parseEnv, type AppEnvConfig } from '@erp/config';
import { WorkerQueueRegistryService } from './queues/worker-queue-registry.service';
import { WORKER_ENV_TOKEN, WorkerRuntimeService } from './worker-runtime.service';

@Module({})
export class WorkerAppModule {
  static register(prevalidatedEnv?: AppEnvConfig): DynamicModule {
    const env: AppEnvConfig = prevalidatedEnv ?? loadEnvConfig();

    return {
      module: WorkerAppModule,
      providers: [
        {
          provide: WORKER_ENV_TOKEN,
          useValue: env,
        },
        WorkerQueueRegistryService,
        WorkerRuntimeService,
      ],
      exports: [WorkerQueueRegistryService, WorkerRuntimeService],
    };
  }

  static registerFromRawEnv(envOverrides: Record<string, unknown>): DynamicModule {
    return WorkerAppModule.register(parseEnv(envOverrides));
  }
}
