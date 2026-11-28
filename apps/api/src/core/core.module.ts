import { Global, Module } from '@nestjs/common';
import { SupabaseAuthConfigService } from './auth/supabase-auth-config.service';
import { DatabaseLifecycleService } from './database/database-lifecycle.service';
import { RedisLifecycleService } from './redis/redis-lifecycle.service';
import { SupabaseStorageConfigService } from './storage/supabase-storage-config.service';
import { TelemetryLifecycleService } from './telemetry/telemetry-lifecycle.service';

@Global()
@Module({
  providers: [
    DatabaseLifecycleService,
    RedisLifecycleService,
    SupabaseAuthConfigService,
    SupabaseStorageConfigService,
    TelemetryLifecycleService,
  ],
  exports: [
    DatabaseLifecycleService,
    RedisLifecycleService,
    SupabaseAuthConfigService,
    SupabaseStorageConfigService,
    TelemetryLifecycleService,
  ],
})
export class CoreModule {}
