import { Injectable } from '@nestjs/common';
import type { LivenessResponse, ReadinessResponse } from '@erp/contracts';
import { ApiConfigService } from '../../../config/api-config.service';
import { SupabaseAuthConfigService } from '../../../core/auth/supabase-auth-config.service';
import { DatabaseLifecycleService } from '../../../core/database/database-lifecycle.service';
import { RedisLifecycleService } from '../../../core/redis/redis-lifecycle.service';
import { SupabaseStorageConfigService } from '../../../core/storage/supabase-storage-config.service';
import { TelemetryLifecycleService } from '../../../core/telemetry/telemetry-lifecycle.service';
import { evaluateSystemReadiness } from '../domain/health-policy';

const SERVICE_NAME = 'travel-accounting-erp-api';
const SERVICE_VERSION = '0.1.0';

@Injectable()
export class HealthService {
  private readonly startedAtMs = Date.now();

  constructor(
    private readonly config: ApiConfigService,
    private readonly database: DatabaseLifecycleService,
    private readonly redis: RedisLifecycleService,
    private readonly supabaseAuth: SupabaseAuthConfigService,
    private readonly supabaseStorage: SupabaseStorageConfigService,
    private readonly telemetry: TelemetryLifecycleService,
  ) {}

  getLiveness(): LivenessResponse {
    return {
      status: 'ok',
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      environment: this.config.nodeEnv,
      httpAdapter: 'fastify',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(((Date.now() - this.startedAtMs) / 1000) * 100) / 100,
    };
  }

  async getReadiness(): Promise<ReadinessResponse> {
    const [databaseCheck, redisCheck] = await Promise.all([
      this.database.checkReadiness(),
      this.redis.checkReadiness(),
    ]);

    const checks: ReadinessResponse['checks'] = {
      database: databaseCheck,
      redis: redisCheck,
      supabaseAuth: this.supabaseAuth.getReadinessStatus(),
      supabaseStorage: this.supabaseStorage.getReadinessStatus(),
      telemetry: this.telemetry.getReadinessStatus(),
    };

    return {
      status: evaluateSystemReadiness(checks),
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      environment: this.config.nodeEnv,
      timestamp: new Date().toISOString(),
      checks,
    };
  }
}
