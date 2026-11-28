# Tenant Isolation & Row Level Security (RLS) Architecture

> **Defence-in-Depth Rule:** PostgreSQL Row Level Security is a mandatory last line of defence inside the database engine — **never** a replacement for NestJS authentication (Supabase JWKS JWT verification) or PostgreSQL membership/RBAC checks (Phase 03).

---

## 1. Multi-Layer Isolation Trust Boundary

1. **Untrusted Edge / Client:** Frontend clients, webhooks, or API callers **cannot** establish or override PostgreSQL tenant/company context. Client headers (`x-company-id`, `x-branch-id`) are treated solely as requested scope selectors validated against backend membership tables.
2. **Trusted Backend Infrastructure (NestJS):** After Phase 03 verifies the Supabase JWT (`sub`) and resolves authorised `(tenantId, companyId, branchIds, permissions)` from PostgreSQL membership tables, NestJS propagates verified scope through `AsyncLocalStorage` and enters `executeUnifiedPrismaTenantTransaction` or `withTenantTransaction`.
3. **Transaction-Scoped PostgreSQL Context (`SET LOCAL`):** Inside the active transaction, the backend executes parameterised `SELECT set_config('app.current_tenant_id', $1, true)` (and optional `app.current_company_id`, `app.current_actor_id`). Because `is_local = true`, PostgreSQL automatically resets these settings on `COMMIT` or `ROLLBACK` — completely preventing pooled-connection leakage across Supavisor or `pg.Pool`.
4. **PostgreSQL Engine Enforcement:** Every protected table enables **`ENABLE ROW LEVEL SECURITY`** AND **`FORCE ROW LEVEL SECURITY`** (preventing even non-superuser table owners from accidentally bypassing RLS), while the application connects strictly as restricted **`erp_app_runtime` (`NOSUPERUSER NOBYPASSRLS`)**.

---

## 2. Fail-Closed Security Helper Functions (`platform` Schema)

Implemented in migration `20261128073100_phase02_rls_helpers_and_grants`:

| Function                                                     | Security Mode                                             | Behaviour on Missing / Empty / Malformed Context                                                                                                                                                                              |
| ------------------------------------------------------------ | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform.current_tenant_id()`                               | `SECURITY INVOKER STABLE`, `SET search_path = pg_catalog` | Missing, empty, or malformed non-UUID -> returns `NULL` -> `tenant_id = NULL` evaluates to `UNKNOWN` (**fail-closed**, 0 rows visible, writes rejected)                                                                       |
| `platform.current_company_id()`                              | `SECURITY INVOKER STABLE`, `SET search_path = pg_catalog` | Missing, empty, or malformed non-UUID -> returns `NULL`                                                                                                                                                                       |
| `platform.current_actor_id()`                                | `SECURITY INVOKER STABLE`, `SET search_path = pg_catalog` | Missing, empty, or malformed non-UUID -> returns `NULL`                                                                                                                                                                       |
| `platform.matches_optional_company_scope(p_company_id UUID)` | `SECURITY INVOKER STABLE`, `SET search_path = pg_catalog` | Unset/blank -> `TRUE` (tenant-level query permitted); valid UUID -> `p_company_id = v_raw::uuid`; **malformed non-UUID -> `FALSE` (strictly fail-closed; prevents malformed input from widening scope to the whole tenant!)** |

- `PUBLIC` execution is explicitly revoked on all 4 functions; `EXECUTE` is granted strictly to `erp_app_runtime`.
- All 4 helpers are **`SECURITY INVOKER`** — zero `SECURITY DEFINER` privilege escalation exists in Phase 02.

---

## 3. Implemented Phase 02 RLS Policies (`platform` Schema)

| Table                | Policy Name                              | Role              | `USING` (Read / Update / Delete Filter)                                                            | `WITH CHECK` (Insert / Update Ownership Guard)                                         |
| -------------------- | ---------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `platform.tenants`   | `rls_tenants_tenant_isolation`           | `erp_app_runtime` | `id = platform.current_tenant_id()`                                                                | `id = platform.current_tenant_id()`                                                    |
| `platform.companies` | `rls_companies_tenant_company_isolation` | `erp_app_runtime` | `tenant_id = platform.current_tenant_id() AND platform.matches_optional_company_scope(id)`         | Same as `USING` (blocks cross-tenant inserts & cross-tenant `tenant_id` reassignments) |
| `platform.branches`  | `rls_branches_tenant_company_isolation`  | `erp_app_runtime` | `tenant_id = platform.current_tenant_id() AND platform.matches_optional_company_scope(company_id)` | Same as `USING` (paired with composite FK `fk_branches_tenant_company`)                |

---

## 4. Phase 03 Anti-Recursion Membership Resolution Architecture

When Phase 03 introduces `platform.users`, `platform.tenant_memberships`, and `platform.company_memberships`, resolving which tenant(s) an authenticated Supabase JWT `sub` belongs to occurs **before** `app.current_tenant_id` is known. To avoid circular RLS recursion or exposing unrestricted cross-tenant reads to `erp_app_runtime`:

1. Membership tables will remain protected by tenant RLS for all ordinary queries.
2. A single narrowly scoped **`SECURITY DEFINER`** bootstrap lookup function — `platform.resolve_user_memberships(p_supabase_auth_user_id UUID)` — owned by `erp_migrator` (with `SET search_path = pg_catalog, platform`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO erp_app_runtime`) will return **strictly** the active `(tenant_id, company_id, branch_ids, role_codes)` belonging to the verified `p_supabase_auth_user_id` argument passed by `SupabaseJwtAuthGuard`.
3. Because the function takes the verified JWT `sub` and returns only membership keys (no financial or operational data), it eliminates RLS self-recursion without granting `erp_app_runtime` `BYPASSRLS` or unrestricted cross-tenant table access.
4. Platform-level SaaS tenant provisioning (creating a brand-new tenant before membership exists) will remain isolated behind platform-admin workflows with explicit audit logging and never exposed through ordinary tenant API endpoints.
