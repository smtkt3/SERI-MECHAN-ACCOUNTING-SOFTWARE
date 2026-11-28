# Workspace Rule 04 — Database, 12 Logical Schemas, Migrations & Verification

Applies to Prisma schemas, SQL queries, migrations, CI pipelines, and test suites.

## 12 Approved Logical PostgreSQL Schemas & Least Privilege

All tables live inside **one physical Supabase PostgreSQL database** organised into 12 logical schemas declared via Prisma 7 GA `multiSchema`:
`platform`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting`, `config`.

1. **Single Authoritative Schema & Ownership:** `packages/database/prisma/` owns all 12 schemas and migrations (run as `erp_migrator`). Local Docker bootstrap (`init-roles.sql`) provisions only `erp_app_runtime` (`NOBYPASSRLS`) and never creates competing schemas.
2. **Least-Privilege Schema Access:** Never grant unrestricted `INSERT, UPDATE, DELETE` across all schemas. `audit` tables grant runtime `SELECT, INSERT` only; posted `accounting` ledger tables prohibit `DELETE` and block `UPDATE` via immutability triggers. Never modify Supabase `auth` or `storage` schemas; never expose the 12 schemas to Supabase PostgREST `anon` or `authenticated` roles.
3. **Credential, Pooling & Timeout Separation:** Runtime uses `DATABASE_URL` (Supavisor Transaction Pooler `:6543`, `erp_app_runtime`, bounded statement/query timeouts, mandatory `pool.on('error')`). Migrations use `DIRECT_DATABASE_URL` (`:5432` Direct/Session, strictly rejecting `:6543`, configured in `prisma.config.ts`).
4. **Unified Transaction Boundary & Uncertain Commits:** Combined Prisma ORM + native SQL operations MUST execute inside the same Prisma interactive transaction (`executeUnifiedPrismaTenantTransaction`) with `SET LOCAL` tenant context. Never acquire a separate `pg.PoolClient` outside an active Prisma transaction while claiming atomicity. Never blindly auto-retry an `UncertainTransactionCommitError` without idempotency reconciliation.
5. **Forbidden Commands:**
   - Never run `prisma db push` against staging or production.
   - Never run `prisma migrate reset` against any shared or remote database.
   - Never auto-run migrations inside API/worker startup (`main.ts`).
   - Never disable TLS certificate verification (`sslmode=no-verify`, `sslmode=disable`, `rejectUnauthorized: false`) for any non-local database.
   - Never connect to remote/production Supabase projects without explicit user authorisation.
6. **Parameterised SQL Only:** Native PostgreSQL SQL MUST use positional parameters (`$1`, `$2`) or Prisma tagged `Prisma.sql`.

## Testing & Verification Discipline

1. **Real PostgreSQL for Financial Tests:** Phase 02+ schema, RLS isolation, ledger, concurrency, and period-locking tests MUST execute against real PostgreSQL (Testcontainers or disposable local PostgreSQL), never mocks alone.
2. **No Green-Washing:** Never disable strict TypeScript checks, skip failing tests, add blanket `eslint-disable`, or cast with `as any`.
3. **Readiness Honesty & Sanitization:** Readiness probes MUST distinguish `configured` from verified `up`, return `503` when PostgreSQL is unconfigured/unreachable, and sanitize raw host/port errors in staging/production.
4. **Truthful Reporting:** Clearly classify every item as _RESOLVED AND VERIFIED_, _IMPLEMENTED BUT UNVERIFIED_, _DEFERRED WITH JUSTIFICATION_, _BLOCKED_, or _NOT APPLICABLE WITH EVIDENCE_. Never fabricate verification outputs.
