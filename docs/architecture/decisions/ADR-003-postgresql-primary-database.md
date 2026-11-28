# ADR-003: Selection of PostgreSQL as Authoritative Financial Database

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Financial accounting systems require strict ACID transactions, exact arbitrary-precision decimal arithmetic (`NUMERIC`), foreign-key and check constraints, row-level concurrency locks (`SELECT ... FOR UPDATE`), window functions for running GL balances and ageing, and native Row Level Security (RLS) for multi-tenant isolation.

## Decision

1. Use **PostgreSQL** exclusively as the single authoritative financial database.
2. Prohibit MongoDB, MySQL, Firebase, Neon, or any NoSQL/eventually-consistent store as primary ledger storage.
3. Enforce critical financial invariants (non-negative debits/credits, unique idempotency keys, composite tenant-aware foreign keys, immutability protections, and RLS policies) directly in PostgreSQL rather than relying solely on application code.

## Consequences

- **Positive:** Battle-tested financial durability, exact `NUMERIC(p,s)` storage, mature SQL analytical capabilities (CTEs, window functions, `FOR UPDATE SKIP LOCKED`), full database portability across cloud providers.
- **Trade-offs:** Requires disciplined connection pool management (ADR-013) and careful query indexing as transaction volumes scale from 1M to 10M+ records (ADR-023).
