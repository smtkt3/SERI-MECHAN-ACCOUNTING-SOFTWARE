# Phase 02 — Implementation Plan: Enterprise Supabase PostgreSQL Database Architecture

> **Project:** Enterprise Travel Accounting ERP (Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation)
> **Phase:** Phase 02 (Prompt 02 in the 30-prompt granular implementation sequence)
> **Phase 01 Baseline Git Commit:** `095c2703b555f8ce6ddfb53bec62f80dd9b57614` (`095c270` on `main`, local only — zero remotes)
> **Date:** 28 November 2026
> **Primary Objective:** Establish the migration-controlled 12-schema PostgreSQL foundation, restricted non-superuser role separation (`postgres` admin / `erp_migrator` / `erp_app_runtime`), initial multi-tenant platform models (`tenants`, `companies`, `branches`), composite tenant-aware foreign keys, fail-closed Row Level Security (RLS), unified Prisma 7 + native SQL transaction verification against real models, safe local development seeding, local backup/restore verification, comprehensive database governance documentation (including 15 Mermaid ER/architecture diagrams), and the Supabase development provisioning runbook.

---

## 1. Verified Baseline & Scope Boundaries

- **Verified Starting Baseline:** Local commit `095c270` (`chore(foundation): verify enterprise ERP architecture and infrastructure`) with 63 passing automated tests (`54` unit/smoke/AST + `9` real PostgreSQL 17 integration tests), `0` failed, `0` skipped, `0` ESLint errors, and `0` production audit vulnerabilities.
- **Explicitly In Scope (Phase 02):**
  1. Multi-file Prisma 7 schema organisation (`packages/database/prisma/schema.prisma` + `packages/database/prisma/models/platform.prisma`) with one authoritative migration history (`packages/database/prisma/migrations/`).
  2. Restricted local 3-role privilege model: `postgres` (local bootstrap admin only), `erp_migrator` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`, owns the 12 ERP schemas & runs Prisma Migrate), and `erp_app_runtime` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`, strictly scoped DML + RLS enforced).
  3. Initial version-controlled Prisma migrations:
     - `20261128073000_phase02_init_schemas_and_platform`: creates all 12 approved logical PostgreSQL schemas (`platform`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting`, `config`), enums (`platform.tenant_status`, `platform.company_status`, `platform.branch_status`), tables (`platform.tenants`, `platform.companies`, `platform.branches`), composite ownership unique/foreign keys, check constraints, and justified B-tree indexes.
     - `20261128073100_phase02_rls_helpers_and_grants`: creates fail-closed `SECURITY INVOKER` RLS context helper functions (`platform.current_tenant_id()`, `platform.current_company_id()`, `platform.current_actor_id()`, `platform.matches_optional_company_scope(uuid)`), enables & forces RLS (`ENABLE` + `FORCE ROW LEVEL SECURITY`) on all 3 platform tables with fail-closed `USING` + `WITH CHECK` policies, revokes `PUBLIC` execution/access, and applies least-privilege runtime grants (`USAGE` on `platform`, `SELECT/INSERT/UPDATE/DELETE` on initial platform tables only — zero access to `_prisma_migrations` or other schemas until their owning phases).
  4. Canonical unified Prisma 7 + Native SQL transaction contract (`executeUnifiedPrismaTenantTransaction` upgraded to tagged `Prisma.sql` eliminating `$executeRawUnsafe` for context binding) verified against actual generated `Tenant`, `Company`, and `Branch` Prisma models.
  5. Safe, idempotent, environment-gated local development seed script (`packages/database/src/seed/dev-seed.ts`) with synthetic multi-tenant / multi-company / multi-branch fixtures only.
  6. Local `pg_dump` / `pg_restore` backup & recovery rehearsal proving schema, constraints, RLS policies, and synthetic data survive full round-trip restore.
  7. Complete 14-document `docs/database/` specification library, 15 Mermaid ER/architecture diagrams (separating implemented vs conceptual future models), Supabase development provisioning runbook (`travel-accounting-erp-dev`, Singapore), and permanent governance updates (`AGENTS.md`, `.agents/rules/04`).
- **Explicitly Out of Scope (Deferred to Later Phases):**
  - Complete Supabase JWT authentication, users, memberships, RBAC/SoD (Phase 03).
  - Financial configuration, currencies table, FX rates, fiscal years, Chart of Accounts (Phase 04).
  - Central double-entry accounting engine, journals, GL, invoices, travel ops, BSP, payroll, tax, frontend (Phases 05–13).
  - Remote Supabase provisioning or executing remote migrations (strictly requires separate explicit authorisation).

---

## 2. Key Architectural Decisions Resolved for Phase 02

1. **Primary Key Strategy (UUIDv7 via Application/Prisma + `UUID` Column):**
   - PostgreSQL 17 natively provides `gen_random_uuid()` (UUIDv4) without extensions, whereas native `uuidv7()` enters PostgreSQL 18. Prisma `7.10.1` natively generates RFC 9562 time-ordered **UUIDv7** (`@default(uuid(7))`) in the client with zero PostgreSQL extension requirements and stores values in standard PostgreSQL `UUID` (`@db.Uuid`) columns.
   - This gives sequential B-tree index locality for high-volume future financial tables (`journal_lines`, `audit.financial_audit_events`, `travel.flight_tickets`) while remaining 100% compatible with PostgreSQL 17 and Supabase.
   - Internal `UUID` primary keys are strictly separated from human-readable business codes (`code`, future `invoice_number`, `journal_number`, `ticket_number`) and external idempotency keys.
2. **Fail-Closed Malformed Company Context Protection:**
   - A naive `current_company_id() IS NULL OR company_id = current_company_id()` policy would silently widen scope if a malformed non-UUID string caused `current_company_id()` to return `NULL`.
   - Phase 02 introduces `platform.matches_optional_company_scope(p_company_id uuid)` (`SECURITY INVOKER STABLE`): returns `TRUE` **only** when `app.current_company_id` is unset/empty OR equals `p_company_id` as a valid UUID, and strictly returns `FALSE` when `app.current_company_id` is malformed!
3. **Restricted Non-Superuser Migration Role (`erp_migrator`) Locally:**
   - `docker-compose.yml`, `docker-compose.test.yml`, and `.github/workflows/ci.yml` keep `postgres` strictly as the container bootstrap administrator (`POSTGRES_USER=postgres`), while `infrastructure/docker/postgres/init-roles.sql` provisions BOTH `erp_migrator` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`) and `erp_app_runtime` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`).
   - All Prisma migrations (`prisma migrate deploy`, `prisma migrate status`, `prisma migrate diff`) execute and are verified strictly under non-superuser `erp_migrator`.
4. **Shadow Database Safety:**
   - Local development defines `SHADOW_DATABASE_URL` pointing strictly to a disposable local shadow database (`travel_erp_shadow` created on local Docker Postgres, owned by `erp_migrator`), enforced with non-local host rejection so Prisma Migrate NEVER targets Supabase dev/staging/production as a shadow database.
5. **Accounting Policy Decisions Impact Assessment (Section 29):**
   - Only structural **Gate A** decisions affect Phase 02 (`POL-00A` 12 schemas — Approved; `POL-00B` PostgreSQL `NUMERIC` precision ceilings — documented cleanly in `docs/database/financial-data-types.md`, zero business tables hardcoded). All **Gate B–D** policies (MPERS vs MFRS, COA, rounding mode, principal vs agent, leases, payroll statutory tables, SST/MyInvois) remain un-hardcoded and open for qualified Malaysian accountant/tax adviser sign-off in Phases 04–12.

---

## 3. Execution Stages & Verification Gates

| Stage       | Deliverable                                                                                             | Exit Proof                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **Stage A** | Baseline verification & local Git commit `095c270` + Phase 02 plan                                      | Clean commit on `main`, zero secrets, zero remotes                                                |
| **Stage B** | Database naming, data types, schema ownership, role & RLS design docs                                   | Consistent cross-referenced standards in `docs/database/`                                         |
| **Stage C** | Non-superuser `erp_migrator` + `erp_app_runtime`, multi-file Prisma 7 schema, 2 controlled migrations   | `prisma validate`, `prisma generate`, `prisma migrate deploy` as `erp_migrator`                   |
| **Stage D** | Upgraded `Prisma.sql` transaction contract + expanded real PostgreSQL 17 integration tests              | Tenant/company/privilege/connection/Prisma-model/unified-TX tests passing under `erp_app_runtime` |
| **Stage E** | Safe local dev seed script, local `pg_dump`/restore rehearsal, Supabase provisioning runbook            | Verified idempotent local seed + clean restore + zero remote DB touches                           |
| **Stage F** | Complete 14 `docs/database/` docs + 15 Mermaid ER diagrams + full Section 32 regression & Docker builds | 100% pass across all builds, lint, typecheck, unit/AST/integration tests, audits & Docker images  |
