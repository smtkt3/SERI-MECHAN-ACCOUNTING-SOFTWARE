import { Global, Module, type DynamicModule } from '@nestjs/common';
import { loadEnvConfig, type AppEnvConfig } from '@erp/config';
import { ApiConfigService, APP_ENV_CONFIG_TOKEN } from './api-config.service';

@Global()
@Module({})
export class ApiConfigModule {
  static forRoot(prevalidatedEnv?: AppEnvConfig): DynamicModule {
    const validatedEnv: AppEnvConfig = prevalidatedEnv ?? loadEnvConfig();

    return {
      module: ApiConfigModule,
      providers: [
        {
          provide: APP_ENV_CONFIG_TOKEN,
          useValue: validatedEnv,
        },
        {
          provide: ApiConfigService,
          useFactory: (env: AppEnvConfig) => new ApiConfigService(env),
          inject: [APP_ENV_CONFIG_TOKEN],
        },
      ],
      exports: [APP_ENV_CONFIG_TOKEN, ApiConfigService],
    };
  }
}
