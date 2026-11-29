# Database Roles, Privileges & Supabase Data API Lockdown

> **Zero-Trust Principle:** Application runtime connections NEVER use a superuser, NEVER own ERP schemas or tables, NEVER have `BYPASSRLS`, and NEVER have access to Prisma migration history (`public._prisma_migrations`) or unactivated schemas.

---

## 1. Three-Role Separation Model (Verified Locally in Phase 02)

| Role                                                                        | Attributes (`pg_roles`)                                                                      | Scope & Responsibilities                                                                                                                                                                                                                                                                  | Strictly Prohibited                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`postgres`** _(Bootstrap Admin — local Docker / Supabase platform owner)_ | `SUPERUSER` (platform managed)                                                               | Initial environment bootstrap only (`init-roles.sql` locally; one-time role creation on Supabase)                                                                                                                                                                                         | NEVER used by NestJS API, Worker, or Prisma Migrate                                                                                                                                                                                 |
| **`erp_migrator`** _(Restricted Non-Superuser Migration Role)_              | `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`, `0` inherited memberships | Connects via `DIRECT_DATABASE_URL` (`:5432`); creates and owns all 12 approved ERP schemas, tables, constraints, triggers, RLS helpers/policies, `public._prisma_migrations`, and scoped grants to `erp_app_runtime`                                                                      | Cannot create/alter roles, cannot escalate to superuser, cannot bypass `FORCE ROW LEVEL SECURITY` on runtime queries, never used by running API/worker                                                                              |
| **`erp_app_runtime`** _(Restricted Application Runtime Role)_               | `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`, `0` inherited memberships | Connects via `DATABASE_URL` (Supavisor Session Pooler `:5432`); At Phase 02, grants were `CONNECT, TEMP` on DB, `USAGE` on `platform`, `EXECUTE` on the 4 `platform` RLS helpers, and `SELECT, INSERT, UPDATE, DELETE` on `platform.tenants/companies/branches` (filtered by `FORCE RLS`) | Cannot create schemas/tables, cannot `ALTER` tables or disable RLS, cannot read/write `public._prisma_migrations`, has only the explicit per-schema, table and function privileges granted by current migrations, cannot bypass RLS |

---

## 2. Future Restricted Specialised Roles (Planned — Not Prematurely Provisioned)

Do not create unused database logins before their owning phases; introduce specialised restricted roles only when justified:

| Future Role                | Target Phase            | Intended Least-Privilege Scope                                                                                                                         |
| -------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `erp_reporting_readonly`   | Phase 06 / 13           | `SELECT`-only access to `reporting` views/snapshots and read-only GL projections (zero DML writes, extended reporting statement timeout `300s`)        |
| `erp_worker_runtime`       | Phase 05 / 08           | Scoped outbox/inbox/job processing access if worker privilege separation from interactive API is required                                              |
| `erp_audit_exporter`       | Phase 12                | `SELECT`-only access to `audit` and accounting evidence tables for signed Year-End Audit Pack exports                                                  |
| **Per-End-User DB Logins** | **Explicitly Rejected** | Never create one PostgreSQL role per ordinary application user; SaaS user identity & RBAC are managed via Supabase Auth + PostgreSQL membership tables |

---

## 3. Schema-Specific Future Least-Privilege Grant Profiles (Phases 03–13)

- **`audit` schema (Phase 03/12):** `erp_app_runtime` receives strictly `SELECT, INSERT` ONLY on `financial_audit_events`, `security_audit_logs`, and `document_access_logs` (**NO `UPDATE`, NO `DELETE`**).
- **`accounting` schema (Phase 05):** `erp_app_runtime` receives `NO DELETE` on posted `journal_headers` / `journal_lines`, reinforced by PostgreSQL immutability triggers blocking `UPDATE` on posted rows.
- **Migration History (`public._prisma_migrations`):** Owned by `erp_migrator`; `PUBLIC` and `erp_app_runtime` have zero privileges (`REVOKE ALL ON SCHEMA public FROM PUBLIC`).

---

## 4. Supabase Data API (PostgREST) Protection Rules

1. **Excluded Schemas:** None of the 12 ERP schemas (`platform`, `config`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting`) may EVER be added to Supabase PostgREST `Exposed schemas`.
2. **Zero `anon` / `authenticated` Privileges:** Migration `20261128073100_phase02_rls_helpers_and_grants` explicitly revokes all schema privileges from `anon` and `authenticated` (when those Supabase-managed roles exist on hosted PostgreSQL), and `init-roles.sql` sets `ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator REVOKE ALL ON TABLES/SEQUENCES/FUNCTIONS FROM PUBLIC`.
3. **Untouched Supabase-Managed Schemas:** Migrations and scripts NEVER alter Supabase-managed `auth`, `storage`, `realtime`, or `extensions` schemas or modify Supabase-managed system roles beyond revoking access to ERP-owned schemas.
4. **View Protection:** Future reporting views in `reporting` MUST declare `WITH (security_invoker = true)` (PostgreSQL 15+) so RLS policies on underlying tables remain enforced for the invoking role.
