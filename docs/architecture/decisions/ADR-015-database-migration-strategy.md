# ADR-015: Database Migration Strategy and Safety Controls

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Uncontrolled schema changes, auto-migrations during rolling container restarts, or running destructive CLI commands (`prisma db push`, `prisma migrate reset`) against shared/production databases pose severe data-loss and availability risks for a financial ledger.

## Decision

1. Maintain **one authoritative Prisma schema and SQL migration history** in `packages/database/prisma/` configured via Prisma 7's `packages/database/prisma.config.ts` targeting `DIRECT_DATABASE_URL`.
2. Require **expand-and-contract** backwards-compatible migrations for production zero-downtime releases (never drop/rename columns still read by live containers in a single step).
3. **Never** run migrations automatically during `apps/api` or `apps/worker` application bootstrap. Execute `prisma migrate deploy` strictly as a gated, pre-release CI/CD step with backup/PITR verification.
4. Explicitly **prohibit**:
   - `prisma db push` against staging or production.
   - `prisma migrate reset` against any shared, staging, or production database.
   - Connecting to remote/production Supabase instances from AI development sessions without explicit user approval.
5. Support raw SQL custom migration steps inside Prisma Migrate SQL files for PostgreSQL constraints, partial indexes, immutability triggers, and Row Level Security policies that Prisma's DSL cannot express natively.

## Consequences

- **Positive:** Deterministic, version-controlled, peer-reviewed schema evolution including native PostgreSQL RLS and financial check constraints; zero risk of accidental startup migration races.
- **Trade-offs:** Requires disciplined two-phase migrations for destructive column removals and manual review of generated SQL before applying to staging/production.
