import { createServer, type Server, type ServerResponse } from 'node:http';
import { type AddressInfo } from 'node:net';
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { redactConnectionUrl, type AppEnvConfig, type WorkerMode } from '@erp/config';
import {
  createEventLoopMonitor,
  createStructuredLogger,
  initializeTelemetry,
  type EventLoopMonitorHandle,
  type TelemetryRuntimeHandle,
} from '@erp/observability';
import Redis from 'ioredis';
import type { Logger } from 'pino';
import { createRedisProbeOptions } from './queues/redis-connection-policy';
import { WorkerQueueRegistryService } from './queues/worker-queue-registry.service';
import { CalendarHealth } from './calendar-health';

export const WORKER_ENV_TOKEN = Symbol('WORKER_ENV_TOKEN');

export interface WorkerRuntimeSummary {
  readonly mode: WorkerMode;
  readonly status: 'ready' | 'unavailable' | 'standby' | 'shutting_down';
  readonly registeredQueues: number;
  readonly databaseConfigured: boolean;
  readonly redisConfigured: boolean;
  readonly redisVerified: boolean;
  readonly calendar: ReturnType<CalendarHealth['summary']>;
  readonly telemetryEnabled: boolean;
  readonly healthServerPort: number | null;
}

/**
 * Independent NestJS Worker lifecycle coordinator (ADR-017, ADR-018, HIGH-06).
 *
 * Supported execution modes (`WORKER_MODE`):
 * - `standby`: Safe Phase 01 daemon mode — requires no Redis, exposes internal HTTP
 *   liveness/readiness probe server (`/health/live`, `/health/ready`) to stay cleanly alive
 *   without busy timers, and exits gracefully on SIGINT/SIGTERM.
 * - `active`: Production processing mode — strictly requires reachable `REDIS_URL`;
 *   fails fast at startup if Redis is missing or unreachable rather than pretending readiness.
 * - `smoke`: One-shot startup validation mode — verifies config/DI, logs summary, and exits 0.
 */
@Injectable()
export class WorkerRuntimeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger: Logger;
  private readonly telemetry: TelemetryRuntimeHandle;
  private readonly eventLoopMonitor: EventLoopMonitorHandle;
  private readonly mode: WorkerMode;
  private healthServer: Server | null = null;
  private healthServerPort: number | null = null;
  private redisProbeClient: Redis | null = null;
  private redisVerified = false;
  private readinessProbe?: Promise<void>;
  private shuttingDown = false;

  constructor(
    @Inject(WORKER_ENV_TOKEN) private readonly env: AppEnvConfig,
    private readonly queueRegistry: WorkerQueueRegistryService,
    @Inject(CalendarHealth) private readonly calendar: CalendarHealth,
  ) {
    this.mode = env.WORKER_MODE;
    const serviceName =
      env.OTEL_SERVICE_NAME === 'travel-erp-api' ? 'travel-erp-worker' : env.OTEL_SERVICE_NAME;

    this.logger = createStructuredLogger({
      serviceName,
      environment: env.NODE_ENV,
      level: env.LOG_LEVEL,
      pretty: env.LOG_PRETTY,
    });

    this.telemetry = initializeTelemetry({
      serviceName,
      otlpEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT,
    });

    this.eventLoopMonitor = createEventLoopMonitor(20);
  }

  getSummary(): WorkerRuntimeSummary {
    const calendar = this.calendar.summary();
    const calendarReady = calendar.status === 'disabled' || calendar.status === 'ready';
    const status = this.shuttingDown
      ? 'shutting_down'
      : this.mode === 'active'
        ? this.redisVerified && calendarReady
          ? 'ready'
          : 'unavailable'
        : 'standby';

    return {
      mode: this.mode,
      status,
      registeredQueues: this.queueRegistry.listQueues().length,
      databaseConfigured: Boolean(this.env.DATABASE_URL),
      redisConfigured: Boolean(this.env.REDIS_URL),
      redisVerified: this.redisVerified,
      calendar,
      telemetryEnabled: this.telemetry.enabled,
      healthServerPort: this.healthServerPort,
    };
  }

  async onModuleInit(): Promise<void> {
    if (this.mode === 'active') {
      await this.verifyActiveModeRequirements();
    }

    if (this.mode !== 'smoke') {
      await this.startHealthServer();
    }

    const summary = this.getSummary();
    this.logger.info(
      {
        ...summary,
        redisTarget: redactConnectionUrl(this.env.REDIS_URL),
        databaseTarget: redactConnectionUrl(this.env.DATABASE_URL),
        queues: this.queueRegistry.listQueues().map((q) => ({
          name: q.name,
          concurrency: q.defaultConcurrency,
          workerThreads: q.usesWorkerThreads,
        })),
      },
      `Enterprise Travel Accounting ERP Worker initialised (mode=${this.mode})`,
    );
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;

    if (this.healthServer) {
      const serverToClose = this.healthServer;
      this.healthServer = null;
      await new Promise<void>((resolve) => {
        serverToClose.close(() => {
          resolve();
        });
      });
      this.healthServerPort = null;
    }

    if (this.redisProbeClient) {
      const clientToClose = this.redisProbeClient;
      this.redisProbeClient = null;
      await clientToClose.quit().catch(() => {
        clientToClose.disconnect();
      });
    }

    this.eventLoopMonitor.stop();
    await this.telemetry.shutdown();
    this.logger.info('Enterprise Travel Accounting ERP Worker shut down cleanly');
  }

  private async verifyActiveModeRequirements(): Promise<void> {
    if (!this.env.REDIS_URL) {
      throw new Error(
        'Cannot start worker in WORKER_MODE=active without REDIS_URL configured. Use WORKER_MODE=standby for Phase 01 non-Redis standby or configure REDIS_URL.',
      );
    }

    const client = new Redis(this.env.REDIS_URL, createRedisProbeOptions(2_000));
    client.on('error', (error: Error) => {
      this.logger.warn(
        { target: redactConnectionUrl(this.env.REDIS_URL), error: error.message },
        'Worker Redis startup probe error',
      );
    });
    this.redisProbeClient = client;

    try {
      await client.connect();
      await client.ping();
      this.redisVerified = true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown Redis error';
      client.disconnect();
      this.redisProbeClient = null;
      throw new Error(
        `Cannot start worker in WORKER_MODE=active: Redis connectivity check failed (${message}).`,
        { cause: error },
      );
    }
  }

  private async checkActiveRedis(): Promise<void> {
    const client = this.redisProbeClient;
    if (!client || this.shuttingDown) return;
    try {
      if (client.status === 'end' || client.status === 'wait') await client.connect();
      await client.ping();
      this.redisVerified = true;
    } catch {
      this.redisVerified = false;
    }
  }

  private async sendReadiness(res: ServerResponse): Promise<void> {
    if (this.mode === 'active' && !this.shuttingDown) {
      this.readinessProbe ??= this.checkActiveRedis().finally(() => {
        this.readinessProbe = undefined;
      });
      await this.readinessProbe;
    }
    const summary = this.getSummary();
    const isReady = summary.status === 'standby' || summary.status === 'ready';
    res.statusCode = isReady ? 200 : 503;
    res.end(
      JSON.stringify({
        ...summary,
        ready: isReady,
        timestamp: new Date().toISOString(),
      }),
    );
  }

  private async startHealthServer(): Promise<void> {
    const server = createServer((req, res) => {
      const url = req.url ?? '/';
      res.setHeader('content-type', 'application/json; charset=utf-8');

      if (url === '/health/live') {
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            status: 'ok',
            service: 'travel-erp-worker',
            mode: this.mode,
            eventLoopLagMs: this.eventLoopMonitor.snapshot(),
            timestamp: new Date().toISOString(),
          }),
        );
        return;
      }

      if (url === '/health/ready') {
        void this.sendReadiness(res);
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ status: 404, error: 'Not Found' }));
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.env.WORKER_HEALTH_PORT, this.env.HOST, () => {
        server.off('error', reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo | null;
    this.healthServer = server;
    this.healthServerPort = address?.port ?? this.env.WORKER_HEALTH_PORT;
  }
}
