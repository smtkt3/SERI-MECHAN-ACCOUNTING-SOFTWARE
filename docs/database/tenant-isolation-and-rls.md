# Tenant Isolation & Row Level Security (RLS) Architecture (Phase 02 + Phase 03 Hardened)

> **Defence-in-Depth Rule:** PostgreSQL Row Level Security is a mandatory last line of defence inside the database engine — **never** a replacement for NestJS authentication (Supabase JWKS JWT verification) or PostgreSQL membership/RBAC checks.

---

## 1. Multi-Layer Isolation Trust Boundary

1. **Untrusted Edge / Client:** Frontend clients, webhooks, or API callers **cannot** establish or override PostgreSQL tenant/company/branch context. Client headers (`x-tenant-id`, `x-company-id`, `x-branch-id`) are untrusted selectors validated strictly against backend membership tables.
2. **Trusted Backend Infrastructure (NestJS):** After `JwtAuthenticationGuard` cryptographically verifies the Supabase JWT (`sub`, `email`, `aal`) via `jose`, `ScopeResolutionGuard` resolves authorised memberships via `platform.resolve_user_memberships`, validates active user/membership status and requested scope hierarchy, and propagates `AuthenticatedRequestContext`.
3. **Transaction-Scoped PostgreSQL Context (`SET LOCAL`):** Inside every active transaction (`executeUnifiedPrismaTenantTransaction` or `withTenantTransaction`), NestJS binds parameterised `set_config(..., true)` for:
   - `app.current_tenant_id`
   - `app.current_scope_level` (`'tenant' | 'company' | 'branch'` — explicit, never silently widened!)
   - `app.current_company_id` (required for `'company'` and `'branch'`)
   - `app.current_branch_id` (required for `'branch'`)
   - `app.current_actor_id`
     Because `is_local = true`, PostgreSQL automatically resets every setting on `COMMIT` or `ROLLBACK` — completely preventing pooled-connection leakage across Supavisor or `pg.Pool`.
4. **PostgreSQL Engine Enforcement:** All tenant/company/branch/audit tables enforce **`ENABLE ROW LEVEL SECURITY`** AND **`FORCE ROW LEVEL SECURITY`**, while runtime connects strictly as **`erp_app_runtime` (`NOSUPERUSER NOBYPASSRLS`)**.

---

## 2. Hardened Fail-Closed Security Helper Functions (`platform` Schema — Migration 04)

Phase 03 closed Phase 02's absent-company-ID assumption so missing scope variables **always fail closed (`FALSE`)**:

| Function                                                     | Security Mode                                                       | Fail-Closed Behaviour                                                                                                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `platform.current_tenant_id()`                               | `SECURITY INVOKER STABLE`, `SET search_path = pg_catalog`           | Missing, empty, or malformed UUID -> `NULL` -> `0` rows visible, writes rejected                                                                       |
| `platform.current_scope_level()`                             | `SECURITY INVOKER STABLE`, `SET search_path = pg_catalog`           | Returns `'tenant' \| 'company' \| 'branch'` only on exact match; otherwise `NULL`                                                                      |
| `platform.current_company_id()` / `current_branch_id()`      | `SECURITY INVOKER STABLE`, `SET search_path = pg_catalog`           | Missing, empty, or malformed UUID -> `NULL`                                                                                                            |
| `platform.matches_company_scope(p_company_id UUID)`          | `SECURITY INVOKER STABLE`, `SET search_path = pg_catalog, platform` | Missing/invalid `scope_level` -> `FALSE`; present `company_id` MUST match; absent `company_id` returns `TRUE` **ONLY** when `scope_level = 'tenant'`   |
| `platform.matches_optional_company_scope(p_company_id UUID)` | `SECURITY INVOKER STABLE`, `SET search_path = pg_catalog, platform` | Delegates strictly to `matches_company_scope(p_company_id)` (hardens Phase 02 `companies` policy seamlessly)                                           |
| `platform.matches_branch_scope(p_company_id, p_branch_id)`   | `SECURITY INVOKER STABLE`, `SET search_path = pg_catalog, platform` | Requires `matches_company_scope`; present `branch_id` MUST match; absent `branch_id` returns `FALSE` when `scope_level = 'branch'` or missing          |
| `platform.matches_optional_org_scope(p_company, p_branch)`   | `SECURITY INVOKER STABLE`, `SET search_path = pg_catalog, platform` | Enforces exact tenant/company/branch visibility on mixed-scope tables (`departments`, `role_assignments`, `user_invitations`, `audit.security_events`) |

---

## 3. Implemented Phase 02 + Phase 03 RLS Policies & Privilege Matrix

| Table                          | `FORCE RLS` | `erp_app_runtime` Grants   | Isolation & Protection Summary                                                                                         |
| ------------------------------ | ----------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `platform.tenants`             | Yes         | `SELECT, UPDATE`           | Tenant ID match; `INSERT` & `DELETE` revoked (controlled provisioning procs only)                                      |
| `platform.companies`           | Yes         | `SELECT, INSERT, UPDATE`   | Tenant + fail-closed `matches_company_scope`; `DELETE` revoked (lifecycle deactivation only)                           |
| `platform.branches`            | Yes         | `SELECT, INSERT, UPDATE`   | Tenant + fail-closed `matches_branch_scope`; `DELETE` revoked                                                          |
| `platform.departments`         | Yes         | `SELECT, INSERT, UPDATE`   | Tenant + `matches_optional_org_scope(company_id, branch_id)`; composite FK to `(tenant, company, branch)`; no `DELETE` |
| `platform.users`               | Yes         | `SELECT, UPDATE`           | Visible/updatable ONLY for active members of `current_tenant_id()`; blocks modifying `is_platform_admin`; no `DELETE`  |
| `platform.external_identities` | Locked      | **NONE (0 direct grants)** | Accessible strictly via controlled `SECURITY DEFINER` procs (`resolve_user_memberships`, `accept_user_invitation`)     |
| `platform.tenant_memberships`  | Yes         | `SELECT, INSERT, UPDATE`   | Tenant isolation; no `DELETE`                                                                                          |
| `platform.company_memberships` | Yes         | `SELECT, INSERT, UPDATE`   | Tenant + `matches_company_scope`; composite FK `(tenant, user, tenant_membership_id)`; no `DELETE`                     |
| `platform.branch_memberships`  | Yes         | `SELECT, INSERT, UPDATE`   | Tenant + `matches_branch_scope`; composite FK `(tenant, company, user, company_membership_id)`; no `DELETE`            |
| `platform.permissions`         | Global Ref  | **`SELECT` ONLY**          | Immutable global registry; zero runtime `INSERT`/`UPDATE`/`DELETE`                                                     |
| `platform.roles`               | Yes         | `SELECT, INSERT, UPDATE`   | Read system + own tenant; `INSERT`/`UPDATE` strictly `is_system = false`, `scope_level <> 'platform'`, own tenant      |
| `platform.role_permissions`    | Yes         | `SELECT, INSERT, DELETE`   | Read system + own tenant; write strictly on own tenant's custom (`is_system = false`) roles                            |
| `platform.role_assignments`    | Yes         | `SELECT, INSERT, UPDATE`   | Tenant + org scope; `WITH CHECK` + trigger block `platform` assignments, cross-tenant custom roles, and duplicates     |
| `platform.user_invitations`    | Yes         | `SELECT, INSERT, UPDATE`   | Tenant + org scope; atomic `FOR UPDATE` single-use acceptance via `platform.accept_user_invitation(...)`               |
| `audit.security_events`        | Yes         | **`SELECT, INSERT` ONLY**  | Tenant + org scope on read; `UPDATE`/`DELETE` revoked AND blocked by `trg_security_events_append_only` trigger         |

---

## 4. Controlled `SECURITY DEFINER` Functions (Zero `BYPASSRLS`, Non-Superuser Owner)

Every `SECURITY DEFINER` function is owned by non-superuser **`erp_migrator`** (`NOSUPERUSER NOBYPASSRLS`), revokes `PUBLIC` execute, locks `search_path = pg_catalog, platform[, audit]`, schema-qualifies all objects, and uses zero dynamic SQL:

1. `platform.resolve_user_memberships(p_provider TEXT, p_subject TEXT)` (`GRANT EXECUTE TO erp_app_runtime`) — non-recursive single-identity lookup via 1-hop `TO erp_migrator` RLS policies; clears `app.current_auth_user_id` before returning.
2. `platform.accept_user_invitation(...)` (`GRANT EXECUTE TO erp_app_runtime`) — atomic `FOR UPDATE` single-use invitation acceptance bound to verified JWT `(provider, subject, email)` + atomic membership/role/audit commit.
3. `platform.bootstrap_upsert_tenant_hierarchy(...)` & `platform.bootstrap_upsert_user_access(...)` (**NOT granted to `erp_app_runtime`**; enforces `session_user = 'erp_migrator'`) — strictly for environment-gated local synthetic seeding and IAM bootstrap CLIs.
