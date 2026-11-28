import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { redactConnectionUrl } from '@erp/config';
import type { DependencyCheckResult } from '@erp/contracts';
import Redis from 'ioredis';
import { ApiConfigService } from '../../config/api-config.service';

/**
 * Fast-fail Redis readiness probe client (ADR-017, MED-07).
 *
 * IMPORTANT: Probe clients intentionally use `enableOfflineQueue: false`,
 * `maxRetriesPerRequest: 1`, `commandTimeout: 2000`, and `retryStrategy: () => null`
 * so `/api/v1/health/ready` never hangs on offline command queues.
 * BullMQ worker connections MUST use a separate configuration (`maxRetriesPerRequest: null`)
 * documented in `apps/worker/src/queues/redis-connection-policy.ts`.
 */
@Injectable()
export class RedisLifecycleService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisLifecycleService.name);
  private readonly client: Redis | null;
  private readonly redactedTarget: string;
  private readonly sanitizeErrors: boolean;

  constructor(config: ApiConfigService) {
    const redisUrl = config.redisUrl;
    this.redactedTarget = redactConnectionUrl(redisUrl);
    this.sanitizeErrors = config.isHardenedEnv;

    if (!redisUrl) {
      this.client = null;
      return;
    }

    this.client = new Redis(redisUrl, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 2_000,
      commandTimeout: 2_000,
      retryStrategy: () => null,
    });

    this.client.on('error', (error: Error) => {
      this.logger.warn(
        { target: this.redactedTarget, error: error.message },
        'Redis probe client error',
      );
    });
  }

  async checkReadiness(): Promise<DependencyCheckResult> {
    if (!this.client) {
      return {
        status: 'unconfigured',
        required: false,
        detail: 'REDIS_URL is not configured (optional in Phase 01).',
      };
    }

    const startedAt = performance.now();
    try {
      if (this.client.status === 'wait' || this.client.status === 'end') {
        await this.client.connect();
      }
      const pong = await this.client.ping();
      const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
      return {
        status: 'up',
        required: false,
        latencyMs,
        detail: `Redis PING responded: ${pong}`,
      };
    } catch (error) {
      const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
      const message = error instanceof Error ? error.message : 'Unknown Redis error';
      this.logger.warn(
        { target: this.redactedTarget, errorMessage: message },
        'Redis readiness probe failed',
      );
      return {
        status: 'down',
        required: false,
        latencyMs,
        detail: this.sanitizeErrors
          ? 'Redis connectivity check failed.'
          : `Redis connectivity check failed: ${message}`,
      };
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client) {
      await this.client.quit().catch(() => {
        this.client?.disconnect();
      });
    }
  }
}
