# Workspace Rule 04 — Database, 12 Logical Schemas, Migrations & Verification

Applies to Prisma schemas, SQL queries, migrations, CI pipelines, and test suites.

## 12 Approved Logical PostgreSQL Schemas & Least Privilege

All tables live inside **one physical Supabase PostgreSQL database** organised into 12 logical schemas declared via Prisma 7 GA `multiSchema`:
`platform`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting`, `config`.

1. **Single Authoritative Multi-File Schema & 3-Role Ownership:** `packages/database/prisma/` (`schema.prisma` + `models/*.prisma`) owns all 12 schemas and migrations, executed strictly by restricted non-superuser `erp_migrator` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`). Bootstrap admin (`postgres`) runs `init-roles.sql` only; never create empty future `.prisma` files.
2. **UUIDv7 Keys, Composite FKs, Zero-Extension Triggers & Fail-Closed RLS:** Use `UUID` primary keys (`@default(uuid(7))`, zero PG extensions, never business document numbers), composite ownership FKs (`(tenant_id, company_id) -> platform.companies(tenant_id, id)` with `ON DELETE RESTRICT`), zero-extension advisory-locked (`pg_advisory_xact_lock`) triggers for non-overlapping date ranges and cycle-free COA reparenting (guaranteed PG 17.12 compatibility under `NOSUPERUSER erp_migrator` without `btree_gist`), and `ENABLE + FORCE ROW LEVEL SECURITY` via `SECURITY INVOKER` helpers (`platform.current_tenant_id()`, `platform.current_scope_level()`, `platform.matches_optional_company_scope(uuid)`) that fail closed on missing/empty/malformed context and block branch-to-company writes.
3. **Least-Privilege Schema Access:** Never grant unrestricted `INSERT, UPDATE, DELETE` across all schemas. `erp_app_runtime` has zero DDL, zero `public._prisma_migrations` access, `SELECT`-only on global reference catalogs (`platform.permissions`, `config.currencies`, `accounting.account_templates`, `accounting.account_template_items`), `SELECT, INSERT` only on append-only audit/receipt tables (`audit.security_events`, `audit.financial_configuration_events`, `accounting.account_template_applications`), and ZERO `DELETE` on org, identity, audit, config, and accounting tables. Never modify Supabase `auth`/`storage` schemas or expose the 12 schemas to `anon`/`authenticated`.
4. **Credential, Pooling, Shadow & Timeout Separation:** Runtime uses `DATABASE_URL` (`erp_app_runtime`, Supavisor Session Pooler `:5432` or Direct `:5432`, bounded timeouts, mandatory `pool.on('error')`). Migrations use `DIRECT_DATABASE_URL` (`erp_migrator`, `:5432`, strictly rejecting `:6543`). Optional `SHADOW_DATABASE_URL` is strictly local-only (never Supabase).
5. **Unified Transaction Boundary, Parameterised SQL & Uncertain Commits:** Combined Prisma ORM + native SQL operations MUST execute inside one interactive Prisma transaction via `executeUnifiedPrismaTenantTransaction` using parameterised `Prisma.sql` (`$executeRawUnsafe` prohibited for untrusted inputs). Never acquire a separate `pg.PoolClient` outside an active Prisma transaction while claiming atomicity. Never blindly auto-retry an `UncertainTransactionCommitError` without idempotency reconciliation.
6. **Forbidden Commands:**
   - Never run `prisma db push` against staging or production.
   - Never run `prisma migrate reset` against any shared or remote database.
   - Never run `db:seed:dev` against staging/production or any non-local database host.
   - Never auto-run migrations inside API/worker startup (`main.ts`).
   - Never disable TLS certificate verification (`sslmode=no-verify`, `sslmode=disable`, `rejectUnauthorized: false`) for any non-local database.
   - Never connect to remote/production Supabase projects without explicit user authorisation.

## Testing & Verification Discipline

1. **Real PostgreSQL for Financial Tests:** Phase 02+ schema, RLS isolation, ledger, concurrency, and period-locking tests MUST execute against real PostgreSQL (Testcontainers or disposable local PostgreSQL), never mocks alone.
2. **Disposable PostgreSQL Targets:** Automated integration tests provision a fresh local Testcontainer and reject external database and destination overrides.
3. **No Green-Washing:** Never disable strict TypeScript checks, skip failing tests, add blanket `eslint-disable`, or cast with `as any`.
4. **Readiness Honesty & Sanitization:** Readiness probes MUST distinguish `configured` from verified `up`, return `503` when PostgreSQL is unconfigured/unreachable, and sanitize raw host/port errors in staging/production.
5. **Truthful Reporting:** Clearly classify every item as _RESOLVED AND VERIFIED_, _IMPLEMENTED BUT UNVERIFIED_, _DEFERRED WITH JUSTIFICATION_, _BLOCKED_, or _NOT APPLICABLE WITH EVIDENCE_. Never fabricate verification outputs.
