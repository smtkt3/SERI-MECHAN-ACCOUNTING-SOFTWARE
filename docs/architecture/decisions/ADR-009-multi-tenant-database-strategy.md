# ADR-009: Multi-Tenant Database Isolation and 12 Logical PostgreSQL Schemas

- **Status:** Accepted (Updated Phase 01B)
- **Date:** 2026-11-28

## Context

The ERP starts with Seri Mechan Travel Sdn. Bhd. and is architected for future multi-tenant SaaS commercialisation. Placing 100+ ERP tables inside Supabase's default `public` schema weakens structural boundaries and increases accidental PostgREST exposure risk. Meanwhile, splitting into separate physical databases breaks single-database ACID ledger invariants and increases operational overhead.

## Decision

1. **Shared-Database, Discriminator + RLS Isolation:** Maintain `Platform -> Tenant -> Legal Company -> Branch / Department` hierarchy with composite tenant-aware foreign keys `(tenant_id, company_id, ...)` and scoped unique constraints.
2. **12 Approved Logical PostgreSQL Schemas (One Physical Database):** Declare via Prisma `7.10.1` GA `multiSchema` (`schemas = [...]` in `packages/database/prisma/schema.prisma`):
   `platform`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting`, `config`.
3. **Least-Privilege Per-Schema Access & Supabase Lockdown:**
   - Never expose any of the 12 ERP schemas via Supabase PostgREST (`anon` and `authenticated` roles receive zero privileges).
   - Never modify Supabase-managed `auth` or `storage` schemas.
   - Never grant unrestricted blanket `INSERT, UPDATE, DELETE` across all schemas: `audit` tables grant runtime `SELECT, INSERT` only; posted `accounting` ledger tables prohibit `DELETE` and block `UPDATE` via immutability triggers.
   - Prisma Migrate (`erp_migrator`) solely owns schema/table/RLS creation in Phase 02+; local Docker `init-roles.sql` creates only `erp_app_runtime` (`NOSUPERUSER NOBYPASSRLS`) to avoid competing schema creation mechanisms.
4. **Transaction-Scoped `SET LOCAL` Context & Unified Prisma/SQL Boundary:** Bind `set_config('app.current_tenant_id', $1, true)` and `set_config('app.current_company_id', $2, true)` inside the exact same transaction and connection (`withTenantTransaction` or `executeUnifiedPrismaTenantTransaction`), paired with `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`.

## Consequences

- **Positive:** Strong structural separation by domain within one ACID PostgreSQL database, defence-in-depth against PostgREST exposure and missing `WHERE` clauses, zero pooled-connection tenant leakage.
- **Trade-offs:** Every Prisma model/enum must declare `@@schema("...")`, and combined Prisma + native SQL mutations must execute through `executeUnifiedPrismaTenantTransaction`.
