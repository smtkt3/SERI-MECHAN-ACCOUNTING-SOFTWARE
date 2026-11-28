import type { RedisOptions } from 'ioredis';

/**
 * Distinct Redis client option factories (ADR-017, MED-07).
 *
 * CRITICAL DISTINCTION:
 * 1. Readiness/startup probe clients MUST fail fast (`enableOfflineQueue: false`,
 *    `maxRetriesPerRequest: 1`, `retryStrategy: () => null`) so probes never hang.
 * 2. BullMQ worker/QueueEvents connections MUST set `maxRetriesPerRequest: null`
 *    (mandatory per official BullMQ documentation for blocking commands such as BZPOPMIN;
 *    BullMQ throws an error if `maxRetriesPerRequest` is not null).
 */
export function createRedisProbeOptions(connectTimeoutMs = 2_000): RedisOptions {
  return {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: connectTimeoutMs,
    commandTimeout: connectTimeoutMs,
    retryStrategy: () => null,
  };
}

export function createBullMqWorkerRedisOptions(connectTimeoutMs = 5_000): RedisOptions {
  return {
    maxRetriesPerRequest: null,
    connectTimeout: connectTimeoutMs,
    retryStrategy: (attempt: number) => Math.min(attempt * 500, 10_000),
  };
}
