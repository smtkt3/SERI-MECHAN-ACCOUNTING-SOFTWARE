# ADR-005: Hybrid Persistence — Prisma 7 ORM and Parameterised Native SQL

- **Status:** Accepted
- **Date:** 2026-11-28
- **Supersedes:** Master Blueprint V2 EF Core proposal

## Context

Pure ORMs struggle with complex financial SQL (multi-period Trial Balance, running GL ledgers, AR/AP ageing buckets, window functions, set-based BSP matching, bulk imports), while raw SQL alone increases boilerplate and type drift for master data and standard CRUD aggregates.

During Stage A verification, `prisma@latest` resolved to `8.0.0-rc.36` (release candidate — prohibited), whereas `@prisma/client` and `@prisma/adapter-pg` were stable at `7.10.1`.

## Decision

1. Pin stable **Prisma `7.10.1`** (`prisma`, `@prisma/client`, `@prisma/adapter-pg`) paired with `pg@8.23.1`.
2. Use Prisma 7's `prisma.config.ts` pattern (migrating via `DIRECT_DATABASE_URL`) and runtime `@prisma/adapter-pg` + `pg.Pool` (via `DATABASE_URL`).
3. Use **Prisma** for master data, standard domain aggregates, and authoritative schema migration history.
4. Use **parameterised native PostgreSQL SQL** (`pg` / `Prisma.sql`) for GL aggregation, Trial Balance, ageing, consolidation, reconciliation, and bulk operations. Never interpolate untrusted inputs into SQL strings.

## Consequences

- **Positive:** Type-safe schema evolution and fast developer velocity for entities, paired with uncompromised PostgreSQL query-plan control for millions of ledger rows.
- **Trade-offs:** Both Prisma and native SQL queries MUST share the same transaction/connection wrapper so `SET LOCAL` tenant RLS context and ACID rollback boundaries never split across connections.
