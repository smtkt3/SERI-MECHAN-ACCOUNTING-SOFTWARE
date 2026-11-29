# ADR-013: Database Connection Pooling, Dual-URL Strategy, Timeouts and Transaction Safety

- **Status:** Accepted (Updated Phase 01B)
- **Date:** 2026-11-28

## Context

Supabase exposes three distinct PostgreSQL connection modes (`Supavisor Transaction Pooler :6543`, `Supavisor Session Pooler :5432`, and `Direct :5432`). Production resilience additionally requires idle-client error handling, bounded statement/query timeouts, strict non-local TLS verification, and safe handling of failed `ROLLBACK` or uncertain `COMMIT` outcomes.

## Decision

1. **Dual-URL & Role Separation:**
   - `DATABASE_URL` — Runtime `apps/api` and `apps/worker` via Supavisor Session Pooler (`:5432`) or Direct (`:5432`), with transaction pooling (`:6543`) deferred to a verified scale-out configuration using `erp_app_runtime` (`NOSUPERUSER NOBYPASSRLS`).
   - `DIRECT_DATABASE_URL` — Prisma Migrate CLI (`packages/database/prisma.config.ts`) via Direct or Session Pooler (`:5432`, **strictly rejecting `:6543`**) using `erp_migrator`.
2. **Strict Non-Local TLS Verification:** Reject `sslmode=disable|no-verify` and enforce `ssl: { rejectUnauthorized: true }` for **all non-local databases** regardless of `NODE_ENV`. Allowlist only explicit local/disposable hosts (`localhost`, `127.0.0.1`, `::1`, `postgres`, `postgres-test`).
3. **Workload-Specific Timeout Budgets (`DATABASE_TIMEOUT_POLICIES`):** Enforce connect, statement, query, and idle timeouts tailored to API (`15s` statement), readiness (`3s`), worker (`120s`), and async reporting (`300s`).
4. **Idle Pool Error & Transaction Safety (`HIGH-03`):**
   - Attach mandatory `pool.on('error', ...)` handlers with redacted logging so idle Supavisor disconnects never crash Node.js.
   - In `withTenantTransaction`, preserve original business exceptions if `ROLLBACK` fails, destroy broken sockets (`client.release(true)`) instead of returning them to `pg.Pool`, release each client strictly once, and throw `UncertainTransactionCommitError` on failed `COMMIT` so financial operations reconcile via idempotency keys rather than blind auto-retry.

## Consequences

- **Positive:** Prevents unhandled `EventEmitter` crashes, prevents poisoned sockets or leaked tenant context in `pg.Pool`, prevents runaway query pool exhaustion, and ensures financial commit ambiguity is reconciled idempotently.
- **Trade-offs:** Heavy reporting queries must explicitly execute in `apps/worker` rather than interactive API request handlers.
