# ADR-021: Multi-Layer Testing Strategy with Vitest and Real PostgreSQL

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Financial systems fail catastrophically when transaction boundaries, unique constraints, pessimistic row locks, decimal scales, or Row Level Security policies are verified solely with mocked ORM repositories.

## Decision

1. Standardise on **Vitest `5.1.2`** across the monorepo (with `unplugin-swc` / `@swc/core` where NestJS decorator metadata reflection is required).
2. Enforce **automated architecture dependency tests** (`tests/architecture/`) verifying monorepo DAG rules, Clean Architecture domain purity, and Fastify-only adapter usage on every CI run.
3. Execute API smoke tests against a real bootstrapped NestJS + Fastify instance using `fastify.inject()`.
4. Mandate **real PostgreSQL integration tests** via **Testcontainers (`@testcontainers/postgresql@12.2.2`)** (or disposable Docker/CI PostgreSQL) for all Phase 02+ ledger, concurrency, RLS tenant-isolation, and period-locking suites.
5. Reserve **Playwright** for Phase 03+ web E2E tests and **k6** for Phase 04/07 performance benchmarks against 1M–10M+ synthetic records.

## Consequences

- **Positive:** Fast unified Vitest runner across packages and apps, genuine database-level confidence for financial invariants, automated architectural drift protection.
- **Trade-offs:** Local Testcontainers execution requires Docker Desktop/Engine (currently unavailable on the initial Windows host; CI GitHub Actions runs PostgreSQL service containers, and Docker installation is flagged for Phase 02 local runs).
