# ADR-017: Redis, BullMQ and Distinct Probe vs Worker Connection Policies

- **Status:** Accepted (Updated Phase 01B)
- **Date:** 2026-11-28
- **Supersedes:** Master Blueprint V2 AWS SQS proposal

## Context

Heavy financial workflows (BSPlink imports, bank reconciliation, payroll runs, PDF/Excel audit packs, LHDN MyInvois submissions) require durable asynchronous processing with retries, backoff, and concurrency limits. However, Redis client requirements differ sharply between HTTP readiness probes (must fail fast without offline queuing) and BullMQ blocking workers (require infinite per-request retry semantics).

## Decision

1. Use **Redis** (`ioredis@6.1.0`) and **BullMQ** (activated in Phase 05+/08+ when outbox/queue processors are implemented) for non-authoritative queues, scheduled jobs, rate-limiting stores, and ephemeral caches.
2. **No Paid Redis Required in Phase 01/01B:** `apps/worker` supports explicit `WORKER_MODE` (`standby`, `active`, `smoke`). `standby` requires no Redis and serves internal HTTP liveness/readiness probes; `active` fails fast if `REDIS_URL` is missing or unreachable.
3. **Separate Probe vs BullMQ Client Policies (`MED-07`):**
   - **Readiness/Startup Probe Clients (`createRedisProbeOptions` / `RedisLifecycleService`):** `lazyConnect: true`, `enableOfflineQueue: false`, `maxRetriesPerRequest: 1`, `commandTimeout: 2000`, `retryStrategy: () => null` (never hangs `/health/ready`).
   - **BullMQ Worker / QueueEvents Clients (`createBullMqWorkerRedisOptions`):** MUST set `maxRetriesPerRequest: null` (required by BullMQ for blocking commands such as `BZPOPMIN`; BullMQ throws otherwise) with capped exponential reconnect backoff.
4. **Strict Non-Authoritative Boundary:** NEVER store authoritative financial balances or rely solely on Redis locks for financial invariants; PostgreSQL transactions and the transactional outbox remain authoritative.

## Consequences

- **Positive:** Fast-failing API readiness probes, compliant BullMQ worker stability across transient Redis blips, honest Phase 01 standby mode without paid infrastructure.
- **Trade-offs:** Developers must never share a probe `ioredis` instance with BullMQ workers.
