# Phase 02 — Enterprise Supabase PostgreSQL Database Architecture Completion Report

> **Project:** Enterprise Travel Accounting ERP (Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation)
> **Phase:** Phase 02 (Prompt 02 in the 30-prompt granular implementation sequence)
> **Date:** 28 November 2026
> **Phase 01 Baseline Local Git Commit:** `095c2703b555f8ce6ddfb53bec62f80dd9b57614` (`095c270` — `chore(foundation): verify enterprise ERP architecture and infrastructure`)
> **Local Database Readiness Verdict:** **`PASS — Local database foundation verified and ready for Phase 03`**
> **Hosted Supabase Readiness Status:** **`PREPARED — NOT YET PROVISIONED OR EXECUTED`** (Provisioning runbook complete in `docs/database/supabase-provisioning-runbook.md`; zero remote connections or remote migrations performed pending explicit authorisation).

---

## 1. Executive Summary

Phase 02 establishes the migration-controlled 12-schema PostgreSQL 17 architecture, restricted 3-role security model (`postgres` bootstrap admin / non-superuser `erp_migrator` / restricted `erp_app_runtime`), initial multi-tenant platform models (`platform.tenants`, `platform.companies`, `platform.branches`), composite ownership foreign keys, fail-closed `SECURITY INVOKER` RLS helpers and `FORCE ROW LEVEL SECURITY` policies, canonical parameterised `Prisma.sql` unified transactions, safe local development seeding, local `pg_dump`/`pg_restore` recovery verification, and 14 comprehensive database architecture documents (including 15 Mermaid ER/architecture diagrams).

All **72 automated tests** (`56` unit/smoke/AST + `16` real PostgreSQL 17 integration tests) pass with **0 failures, 0 skipped, 0 lint errors, 0 type errors, and 0 production vulnerabilities**, and both production Linux Alpine Docker images rebuild and boot cleanly against the migrated Phase 02 database.

---

## 2. Implemented Database Artefacts

### 2.1 Logical Schemas Created (12 of 12, All Owned by Non-Superuser `erp_migrator`)

`platform`, `config`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting` (all within one physical PostgreSQL database; `PUBLIC` privileges revoked on all 12 schemas).

### 2.2 Actual Tables Implemented (3 Initial Platform Tables ONLY)

| Schema.Table         | Primary Key                     | Composite Ownership Keys & FKs                                                                                                                                                                                               | Constraints & Indexes                                                                                                                                                                                  | RLS Enforcement                                                 |
| -------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| `platform.tenants`   | `id UUID` (`@default(uuid(7))`) | `uq_tenants_code (code)`                                                                                                                                                                                                     | `ck_tenants_code_format`, `ck_tenants_name_nonempty`, `ck_tenants_timezone_nonempty`, `ck_tenants_version_positive`, `idx_tenants_status`                                                              | `ENABLE + FORCE RLS` (`rls_tenants_tenant_isolation`)           |
| `platform.companies` | `id UUID` (`@default(uuid(7))`) | `fk_companies_tenant (tenant_id -> tenants.id RESTRICT)`, `uq_companies_tenant_id_id (tenant_id, id)`, `uq_companies_tenant_code (tenant_id, code)`                                                                          | `ck_companies_code_format`, `ck_companies_legal_name_nonempty`, `ck_companies_base_currency_iso4217`, `ck_companies_timezone_nonempty`, `ck_companies_version_positive`, `idx_companies_tenant_status` | `ENABLE + FORCE RLS` (`rls_companies_tenant_company_isolation`) |
| `platform.branches`  | `id UUID` (`@default(uuid(7))`) | `fk_branches_tenant (tenant_id -> tenants.id RESTRICT)`, **`fk_branches_tenant_company ((tenant_id, company_id) -> companies(tenant_id, id) RESTRICT)`**, `uq_branches_tenant_company_id`, `uq_branches_tenant_company_code` | `ck_branches_code_format`, `ck_branches_name_nonempty`, `ck_branches_version_positive`, `idx_branches_tenant_company_status`                                                                           | `ENABLE + FORCE RLS` (`rls_branches_tenant_company_isolation`)  |

### 2.3 Versioned Prisma Migrations (`packages/database/prisma/migrations/`)

1. `20261128073000_phase02_init_schemas_and_platform/migration.sql` — 12 logical schemas, `PUBLIC` schema revocation, platform enums, 3 tables, check constraints, unique/B-tree indexes, composite `RESTRICT` foreign keys.
2. `20261128073100_phase02_rls_helpers_and_grants/migration.sql` — `erp_app_runtime` existence guard, 4 fail-closed `SECURITY INVOKER` RLS helper functions (`platform.current_tenant_id()`, `platform.current_company_id()`, `platform.current_actor_id()`, `platform.matches_optional_company_scope(uuid)`), `ENABLE + FORCE ROW LEVEL SECURITY`, 3 policies, minimal runtime grants, and Supabase `anon`/`authenticated` schema revocations.

### 2.4 Database Roles & Verified Privileges

- `postgres`: local container bootstrap administrator only (never used by API, worker, or Prisma Migrate).
- `erp_migrator`: `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`, `0` inherited memberships — owns all 12 schemas and runs `prisma migrate deploy` / `status` / `diff`; cannot create/alter roles or bypass `FORCE RLS`.
- `erp_app_runtime`: `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`, `0` inherited memberships — zero DDL, zero `public._prisma_migrations` access, zero reserved-schema access, strictly governed by `FORCE RLS`.

---

## 3. Verification Evidence Summary

| Check / Command                                    | Exit Code | Verified Result                                                                                                                                                            |
| -------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                   | `0`       | Up to date in 100ms; supply-chain policies passed                                                                                                                          |
| `pnpm prisma:validate`                             | `0`       | Multi-file `prisma/` schema valid (12 logical schemas)                                                                                                                     |
| `pnpm build`                                       | `0`       | 6/6 workspace packages compiled; Prisma 7 generated `Tenant`, `Company`, `Branch` models                                                                                   |
| `pnpm typecheck` & `pnpm typecheck:root`           | `0`       | 10/10 workspace tasks + root tests passed strict TS `6.0.3`                                                                                                                |
| `pnpm lint`                                        | `0`       | ESLint 10 strict type-checked: **0 errors, 0 warnings**                                                                                                                    |
| `pnpm format:check`                                | `0`       | 100% Prettier compliant                                                                                                                                                    |
| `pnpm test` (`test:unit` + `test:architecture`)    | `0`       | **56 passed, 0 failed, 0 skipped** (`@erp/config` 10, `@erp/contracts` 7, `@erp/database` 12, `@erp/observability` 5, `@erp/worker` 4, `@erp/api` 11, AST architecture 7)  |
| `pnpm test:integration`                            | `0`       | **16 passed, 0 failed, 0 skipped** (real PG 17 Testcontainers: `postgres-foundation` 9 + `phase02-database-security` 7)                                                    |
| **Combined Automated Tests**                       | **`0`**   | **`72 passed, 0 failed, 0 skipped`**                                                                                                                                       |
| Clean migration replay & drift (`erp_migrator`)    | `0`       | Deploy #1 applied 2 migrations; Deploy #2 no-op; `migrate status` up to date; `migrate diff --exit-code` = `No difference detected`                                        |
| Local synthetic seed (`pnpm db:seed:dev`)          | `0`       | Ran twice idempotently as `erp_app_runtime` (`2` tenants, `3` companies, `5` branches)                                                                                     |
| Local backup & restore (`pg_dump` -> `pg_restore`) | `0`       | Clean restore onto `travel_erp_restored`: `12` schemas (`erp_migrator`), `2` migrations, `18` constraints, `3` RLS policies, exact synthetic rows & RLS isolation verified |
| Docker builds (`api:phase02`, `worker:phase02`)    | `0`       | API `484 MB` (`erp` UID 100, generated models loadable, live `/health/ready` `200` against migrated PG 17, `SIGTERM` exit `0`); Worker `314 MB` (`--smoke` exit `0`)       |
| `pnpm audit --prod` / `--audit-level=high`         | `0`       | **0 production vulnerabilities**; **0 high/critical** (2 moderate dev-only under `testcontainers > archiver`)                                                              |
| Secret scan & Antigravity rule caps                | `0`       | 181 files scanned, **0 `.env` files**, **0 secret hits**; `AGENTS.md` = 18,548 B, `.agents/rules/*.md` <= 4,070 B                                                          |

---

## 4. Local vs Hosted Readiness & Phase 03 Prerequisites

- **Local Database Foundation:** **`PASS — Local database foundation verified and ready for Phase 03`**.
- **Hosted Supabase (`travel-accounting-erp-dev`, Singapore):** **Not yet provisioned or connected** — execute [supabase-provisioning-runbook.md](../database/supabase-provisioning-runbook.md) ONLY upon explicit project-owner authorisation.
- **Phase 03 Prerequisites:** Keep `095c270` baseline intact (or authorise committing Phase 02 locally), approve starting Phase 03 (Authentication via Supabase JWKS, Users, Tenant/Company/Branch Memberships, Departments, RBAC/SoD, Core Approvals, Private Document Storage metadata).
