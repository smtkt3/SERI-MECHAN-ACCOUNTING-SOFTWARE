import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ERP_QUEUE_NAMES } from '@erp/contracts';
import { describe, expect, it } from 'vitest';
import {
  createBullMqWorkerRedisOptions,
  createRedisProbeOptions,
} from '../src/queues/redis-connection-policy';
import { WorkerQueueRegistryService } from '../src/queues/worker-queue-registry.service';
import { WorkerAppModule } from '../src/worker-app.module';
import { WorkerRuntimeService } from '../src/worker-runtime.service';

describe('@erp/worker Phase 01B lifecycle & Redis connection policy (HIGH-06, MED-07)', () => {
  it('stays alive in standby mode, serves /health/live and /health/ready on ephemeral port, and shuts down cleanly', async () => {
    const app = await NestFactory.createApplicationContext(
      WorkerAppModule.registerFromRawEnv({
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        WORKER_MODE: 'standby',
        WORKER_HEALTH_PORT: '0',
      }),
      { logger: false },
    );

    try {
      const runtime = app.get(WorkerRuntimeService);
      const registry = app.get(WorkerQueueRegistryService);

      const summary = runtime.getSummary();
      expect(summary.mode).toBe('standby');
      expect(summary.status).toBe('standby');
      expect(summary.redisConfigured).toBe(false);
      expect(summary.redisVerified).toBe(false);
      expect(summary.databaseConfigured).toBe(false);
      expect(summary.registeredQueues).toBe(Object.keys(ERP_QUEUE_NAMES).length);
      expect(summary.healthServerPort).toBeGreaterThan(0);

      const port = summary.healthServerPort;
      const liveResp = await fetch(`http://127.0.0.1:${String(port)}/health/live`);
      expect(liveResp.status).toBe(200);
      const liveJson = (await liveResp.json()) as {
        status: string;
        mode: string;
        eventLoopLagMs: { p95Ms: number };
      };
      expect(liveJson.status).toBe('ok');
      expect(liveJson.mode).toBe('standby');
      expect(typeof liveJson.eventLoopLagMs.p95Ms).toBe('number');

      const readyResp = await fetch(`http://127.0.0.1:${String(port)}/health/ready`);
      expect(readyResp.status).toBe(200);
      const readyJson = (await readyResp.json()) as { ready: boolean; status: string };
      expect(readyJson.ready).toBe(true);
      expect(readyJson.status).toBe('standby');

      const cpuQueues = registry
        .listQueues()
        .filter((q) => q.usesWorkerThreads)
        .map((q) => q.name);
      expect(cpuQueues).toContain(ERP_QUEUE_NAMES.BSP_IMPORTS);
      expect(cpuQueues).toContain(ERP_QUEUE_NAMES.FINANCIAL_REPORTS);
    } finally {
      await app.close();
    }
  });

  it('initialises cleanly in smoke mode without binding an HTTP server', async () => {
    const app = await NestFactory.createApplicationContext(
      WorkerAppModule.registerFromRawEnv({
        NODE_ENV: 'test',
        WORKER_MODE: 'smoke',
      }),
      { logger: false },
    );

    try {
      const runtime = app.get(WorkerRuntimeService);
      const summary = runtime.getSummary();
      expect(summary.mode).toBe('smoke');
      expect(summary.healthServerPort).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('fails fast in active mode when REDIS_URL is unconfigured (HIGH-06)', async () => {
    await expect(
      NestFactory.createApplicationContext(
        WorkerAppModule.registerFromRawEnv({
          NODE_ENV: 'test',
          WORKER_MODE: 'active',
        }),
        { logger: false },
      ),
    ).rejects.toThrow(/Cannot start worker in WORKER_MODE=active without REDIS_URL/);
  });

  it('separates fast-fail Redis probe options from BullMQ maxRetriesPerRequest: null worker options (MED-07)', () => {
    const probeOpts = createRedisProbeOptions(1_500);
    expect(probeOpts.enableOfflineQueue).toBe(false);
    expect(probeOpts.maxRetriesPerRequest).toBe(1);
    expect(probeOpts.commandTimeout).toBe(1_500);
    expect(probeOpts.retryStrategy?.(1)).toBeNull();

    const bullMqOpts = createBullMqWorkerRedisOptions(5_000);
    expect(bullMqOpts.maxRetriesPerRequest).toBeNull();
    expect(bullMqOpts.connectTimeout).toBe(5_000);
    expect(bullMqOpts.retryStrategy?.(2)).toBe(1_000);
  });
});
