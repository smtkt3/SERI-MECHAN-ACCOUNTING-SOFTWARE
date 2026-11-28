# Phase 03 — Enterprise Authentication, Multi-Tenancy, Company Management & Access Control Implementation Plan

> **Project:** Enterprise Travel Accounting ERP (Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation)
> **Phase:** Phase 03 (Prompts 03–04 in the 30-prompt granular implementation sequence)
> **Date:** 28 November 2026
> **Authorised Phase 02 Checkpoint Commit:** `808eb07d37481439f9e9432d9d7112d7a9119db8` (`808eb07` — `feat(database): implement Phase 02 PostgreSQL architecture, RLS and migrations`)
> **Phase 01 Verified Baseline Commit:** `095c2703b555f8ce6ddfb53bec62f80dd9b57614` (`095c270` — intact, unamended)
> **Remote Provisioning Boundary:** Hosted Supabase remains **unprovisioned and disconnected**. Zero remote migrations, zero remote users, zero real emails, zero GitHub pushes.

---

## 1. Objective & Scope Guardrails

Phase 03 establishes the **real backend** identity, multi-tenant organisation hierarchy, RBAC, Segregation of Duties (SoD) policy foundation, MFA assurance-level enforcement, local invitation onboarding, administrative bootstrap, and append-only security audit event architecture — built directly on the verified Phase 01–02 foundation without restarting or replacing any approved technology.

### Strictly In Scope (Phase 03)

1. Cryptographic Supabase Auth JWT verification via `jose@6.2.18` (JWKS + key rotation, asymmetric `ES256`/`RS256`, `iss`, `aud`, `exp`, `nbf`, `sub`, `aal` extraction, bounded fetch timeouts).
2. Persistent identity, organisation, membership, RBAC, invitation, and security-audit schema models via new controlled Prisma migrations (never altering Phase 02 migrations).
3. Hardened fail-closed scope-level RLS (`tenant` / `company` / `branch`) closing Phase 02's absent-company-ID widening risk.
4. Non-recursive, zero-`BYPASSRLS` secure membership lookup (`platform.resolve_user_memberships(p_provider, p_subject)`).
5. Workspace package `@erp/permissions` with version-controlled permission registry (25 implemented Phase 03 permissions + 19 reserved future financial permissions), 15 reconciled canonical role templates, privilege-escalation / delegation engine, and reusable SoD policy contracts.
6. Global deny-by-default NestJS authentication, scope-resolution, permission, and MFA assurance guard pipeline + `AsyncLocalStorage` `AuthenticatedRequestContext`.
7. API-first Zod contracts (`@erp/contracts`) and Clean Architecture / Vertical Slice modules for `/me`, `/tenants`, `/companies`, `/branches`, `/departments`, `/users`, `/roles`, `/permissions`, `/role-assignments`, `/invitations`, and `/security-audit-events`.
8. Local cryptographic JWKS test server (exercising real `jose` verification & key rotation), real PostgreSQL 17 Testcontainers IAM security tests, and full NestJS + Fastify E2E API security regression tests.
9. Comprehensive IAM/security documentation (12 Mermaid diagrams), updated hosted Supabase runbook + Phase 03A verification plan, updated workspace rules, and 42-section completion report.

### Strictly Out of Scope (Deferred to Later Phases)

- Frontend screens (Phase 07+).
- Chart of Accounts, fiscal years, financial periods, exchange rates, sequences (Phase 04).
- Central double-entry accounting engine, journals, financial balances, complete financial approval workflow engine (Phases 05–06+).
- Storing user passwords or Supabase refresh tokens in ERP tables (permanently prohibited).
- Inventing Malaysian accounting/tax/payroll policies or approval thresholds (Gate 1–3 sign-off required).
- Remote hosted Supabase provisioning, real email delivery, or GitHub pushes.

---

## 2. Phase 02 Security Assumptions Hardened in Phase 03

Inspection of Phase 02 migrations (`20261128073000`, `20261128073100`) and runtime grants identified **four security assumptions** that MUST be hardened before exposing organisation and IAM endpoints:

| #   | Phase 02 Assumption                                                                  | Security Risk Under Live APIs                                                                             | Phase 03 Hardening Remediation (Migration 04 + `@erp/database`)                                                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `platform.matches_optional_company_scope(uuid)` returned `TRUE` when unset/blank     | An omitted `companyId` in a bug or header could silently widen company-scoped queries to the whole tenant | Introduce explicit transaction-local `app.current_scope_level` (`'tenant' \| 'company' \| 'branch'`). Missing/empty scope level or missing required company/branch UUID **always fails closed (`FALSE`)**.                                                |
| 2   | `platform.branches` had company-level RLS only (no `app.current_branch_id`)          | Branch-restricted roles (Cashier, Branch Manager, Travel Ops) lacked DB-enforced branch isolation         | Add `platform.current_branch_id()`, `platform.matches_branch_scope(company_id, branch_id)`, and enforce branch-level RLS on `branches`, `branch_memberships`, `departments`, and `role_assignments`.                                                      |
| 3   | `erp_app_runtime` held `DELETE` on `platform.tenants`, `companies`, `branches`       | Accidental or buggy physical delete could violate audit retention or lifecycle governance                 | `REVOKE DELETE` on `platform.tenants`, `companies`, `branches`, `departments`, `users`, `roles`, `tenant_memberships`, `company_memberships`, `branch_memberships` from `erp_app_runtime`. Lifecycle transitions (`inactive`/`suspended`/`revoked`) only. |
| 4   | `erp_app_runtime` held direct `INSERT` on `platform.tenants` (used by Phase 02 seed) | Runtime role could theoretically insert arbitrary tenants if an endpoint bug occurred                     | `REVOKE INSERT` on `platform.tenants` from `erp_app_runtime`. Isolate tenant provisioning strictly into controlled `SECURITY DEFINER` procedures restricted to `erp_migrator` (local bootstrap CLI) or verified active `platform_super_admin`.            |

---

## 3. Database Architecture & Non-Recursive Trust Boundaries (Stage B & C)

### 3.1 New Persistence Models (Controlled Migrations 03 & 04 — Existing Phase 02 Migrations Untouched)

| Schema.Table                   | Ownership Anchor / Composite FKs                                                                                                                         | Lifecycle & Integrity Invariants                                                                                                   | Runtime Access (`erp_app_runtime`)                                                                               |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `platform.departments`         | `(tenant_id, company_id) -> companies(tenant_id, id)`; optional `(tenant_id, company_id, branch_id) -> branches(tenant_id, company_id, id)`              | Unique `(tenant_id, company_id, code)`, optimistic `version >= 1`, `active \| inactive`, `ON DELETE RESTRICT`                      | `SELECT, INSERT, UPDATE` (no `DELETE`), `FORCE RLS` (company/branch scope)                                       |
| `platform.users`               | Global internal identity (`id UUIDv7`); never identified solely by email                                                                                 | `invited \| active \| suspended \| deactivated`, `is_platform_admin`, `version >= 1`, zero password/refresh-token columns          | `SELECT, UPDATE` strictly for members of `current_tenant_id()` (`FORCE RLS`); no `INSERT`/`DELETE`               |
| `platform.external_identities` | `user_id -> users(id) RESTRICT`; unique `(provider, subject)`                                                                                            | `active \| revoked`; immutable authoritative provider+subject binding                                                              | **ZERO direct table grants**; accessed strictly via controlled `SECURITY DEFINER` procs                          |
| `platform.tenant_memberships`  | `tenant_id -> tenants(id)`, `user_id -> users(id)`; unique `(tenant_id, user_id)`, composite unique `(tenant_id, id)`                                    | `invited \| active \| suspended \| revoked`, `version >= 1`                                                                        | `SELECT, INSERT, UPDATE` (no `DELETE`), `FORCE RLS` (tenant scope)                                               |
| `platform.company_memberships` | `(tenant_id, company_id) -> companies(tenant_id, id)`, `(tenant_id, tenant_membership_id) -> tenant_memberships(tenant_id, id)`                          | Unique `(tenant_id, company_id, user_id)`, composite unique `(tenant_id, company_id, id)`, `active \| suspended \| revoked`        | `SELECT, INSERT, UPDATE` (no `DELETE`), `FORCE RLS` (company scope)                                              |
| `platform.branch_memberships`  | `(tenant_id, company_id, branch_id) -> branches(...)`, `(tenant_id, company_id, company_membership_id) -> company_memberships(...)`                      | Unique `(tenant_id, company_id, branch_id, user_id)`, `active \| suspended \| revoked`                                             | `SELECT, INSERT, UPDATE` (no `DELETE`), `FORCE RLS` (branch scope)                                               |
| `platform.permissions`         | Global reference table (NOT tenant RLS)                                                                                                                  | Unique `code`, `module`, `scope_level`, `sensitivity`, `requires_mfa`, `requires_sod`, `is_implemented`                            | **`SELECT` ONLY** (zero `INSERT`/`UPDATE`/`DELETE` — frontend cannot mint permissions)                           |
| `platform.roles`               | `tenant_id` NULL iff `is_system = true`; NOT NULL iff `is_system = false` (`CHECK` constraint)                                                           | Unique partial indexes for system code & `(tenant_id, code)`, `scope_level: platform\|tenant\|company\|branch`, `version`          | `SELECT` (system + own tenant); `INSERT, UPDATE` strictly for `is_system = false` & own tenant (`FORCE RLS`)     |
| `platform.role_permissions`    | `role_id -> roles(id)`, `permission_id -> permissions(id)` composite PK                                                                                  | Only custom tenant roles mutable by runtime                                                                                        | `SELECT` (system + own tenant); `INSERT, DELETE` strictly for `is_system = false` own-tenant roles (`FORCE RLS`) |
| `platform.role_assignments`    | `(tenant_id, user_id) -> tenant_memberships`, optional `(tenant_id, company_id) -> companies`, optional `(tenant_id, company_id, branch_id) -> branches` | `CHECK` enforces scope column consistency (`tenant`: both NULL; `company`: company NOT NULL, branch NULL; `branch`: both NOT NULL) | `SELECT, INSERT, UPDATE` (no `DELETE`), `FORCE RLS` (tenant/company/branch scope)                                |
| `platform.user_invitations`    | `(tenant_id) -> tenants`, optional company/branch composite FKs, `role_id -> roles(id)`                                                                  | Unique `token_hash` (SHA-256), `pending \| accepted \| cancelled \| expired`, `expires_at`, atomic `FOR UPDATE` acceptance         | `SELECT, INSERT, UPDATE` (no `DELETE`), `FORCE RLS` (company/branch scope)                                       |
| `audit.security_events`        | Optional `tenant_id`, `company_id`, `actor_user_id`; append-only security audit log                                                                      | `outcome: success \| denied \| failure`, redacted `metadata` JSONB, DB immutability trigger blocking `UPDATE`/`DELETE`             | **`SELECT, INSERT` ONLY** (zero `UPDATE`/`DELETE`), `FORCE RLS` (tenant/company scope)                           |

### 3.2 Anti-Recursion, Zero-`BYPASSRLS` Membership Resolution Design (Section 12)

To resolve a verified JWT's `(provider, subject)` into memberships BEFORE `app.current_tenant_id` is established — without `BYPASSRLS`, without superuser, without RLS recursion, and without granting `erp_app_runtime` unrestricted cross-tenant `SELECT`:

1. `platform.resolve_user_memberships(p_provider TEXT, p_subject TEXT)` is owned by non-superuser `erp_migrator` (`NOSUPERUSER NOBYPASSRLS`), declared `SECURITY DEFINER`, `SET search_path = pg_catalog, platform`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO erp_app_runtime`.
2. All referenced objects are strictly schema-qualified with zero dynamic SQL.
3. Because `FORCE ROW LEVEL SECURITY` applies even to table owner `erp_migrator`, narrow **1-hop acyclic `FOR SELECT` RLS policies scoped strictly `TO erp_migrator`** authorise reading ONLY rows matching `platform.current_auth_user_id()`.
4. Inside `resolve_user_memberships`:
   - Rejects null/blank `p_provider` or `p_subject` immediately (fail closed, returns empty JSON/null).
   - Queries `platform.external_identities` (which `erp_app_runtime` has zero table privileges on) strictly for `(provider = p_provider AND subject = p_subject)`.
   - Sets transaction-local `app.current_auth_user_id = v_user_id`, reads ONLY that user's profile, tenant/company/branch memberships, active role assignments, and minimal org metadata (`id`, `code`, `name`, `status`), then immediately clears `app.current_auth_user_id = ''` before returning!
5. Because `erp_app_runtime` is NOT `erp_migrator`, manually setting `app.current_auth_user_id` as `erp_app_runtime` yields **0 rows** on every RLS-protected table.

---

## 4. Application, Authorisation & Module Architecture (Stages D–G)

### 4.1 New Shared Workspace Package: `@erp/permissions` (`packages/permissions`)

- Approved dependency direction (enforced via AST test in `tests/architecture/dependency-boundaries.test.ts`):
  - `@erp/permissions -> [@erp/contracts]`
  - `@erp/api -> [@erp/config, @erp/contracts, @erp/database, @erp/observability, @erp/permissions]`
  - `@erp/worker -> [@erp/config, @erp/contracts, @erp/database, @erp/observability, @erp/permissions]`
- Contains:
  - Version-controlled `PERMISSION_REGISTRY` (25 implemented Phase 03 permissions + 19 reserved future financial permissions with module, scope, sensitivity, MFA flag, SoD flag, and implementation status).
  - 15 reconciled canonical `SYSTEM_ROLE_TEMPLATES` mapped to Blueprint V2 SoD roles.
  - Pure domain **Delegation & Privilege Escalation Policy Engine**: blocks self-escalation, delegating permissions the actor does not hold (or lacks delegation authority for), tenant admins granting `platform` roles, company admins acting outside their company, branch admins escalating to company scope, modifying protected system roles, or removing/suspending the last active administrator.
  - Pure domain **Segregation of Duties (SoD) Policy Contracts**: `evaluateMakerCheckerPolicy`, `evaluatePaymentReleaseSeparationPolicy`, `evaluatePayrollApprovalSeparationPolicy`, `evaluatePeriodReopenIndependencePolicy`, `evaluateAuditorReadOnlyPolicy` (foundational contracts + unit tests; full financial approval engine deferred to later phases).

### 4.2 Core Security Pipeline (`apps/api/src/core/`)

- `core/authentication/`:
  - `SupabaseJwtVerifierService` (`jose` `createRemoteJWKSet` + `jwtVerify`, asymmetric `ES256`/`RS256` only, strict `iss`/`aud`/`exp`/`nbf`/`sub`/`aal`, bounded 5s JWKS timeout, automatic `kid` key rotation, zero token-supplied JWKS URLs, zero `user_metadata` role trust).
  - `JwtAuthenticationGuard` (registered globally via `APP_GUARD`; respects explicit `@Public()` strictly limited to `/api/v1/health/live` and `/api/v1/health/ready`).
- `core/tenancy/`:
  - `AuthenticatedRequestContext` + `AsyncLocalStorage` store + `@CurrentAuth()` parameter decorator.
  - `TenantScopeResolutionService` & `ScopeResolutionGuard` (global `APP_GUARD`): calls `platform.resolve_user_memberships`, rejects suspended/deactivated users, validates requested `x-tenant-id` / `x-company-id` / `x-branch-id` strictly against active memberships (returns `403` on unauthorised scope or cross-company branch mismatch, never leaks cross-tenant existence), computes effective permissions at the active scope level, and establishes trusted `DatabaseTenantScope` for all downstream transactions.
- `core/authorization/`:
  - `@Public()`, `@AllowUnscopedAuth()` (for `/me`, `/me/tenants`, `/invitations/accept`), `@RequirePermission(...)`, `@RequireScope(...)`, `@RequireMfa()` decorators.
  - `PermissionGuard` & `MfaAssuranceGuard` (global `APP_GUARD`s): deny-by-default on business endpoints unless explicitly declared with `@RequirePermission` or `@AllowUnscopedAuth`; enforces verified JWT `aal === 'aal2'` on MFA-protected actions when `MFA_ENFORCEMENT_MODE=enforced`.
  - Application-layer `AuthorizationPolicyService` enforcing permission + scope checks inside use cases (never relying on controller decorators alone!).
- `core/security/`:
  - `SecurityAuditWriterService`: writes `audit.security_events` inside the active Prisma transaction for successful admin mutations, and writes denied/auth-failure audit events on an isolated, rate-bounded non-rolled-back transaction so security rejections are preserved even when business transactions abort.

### 4.3 Clean Architecture Vertical Slices (`apps/api/src/modules/`)

Strictly enforcing `domain/` (pure TS, zero NestJS/Fastify/Prisma/`pg` imports), `application/` (use cases + ports), `infrastructure/` (Prisma + parameterised native SQL repositories), and `presentation/` (thin NestJS controllers + Zod pipes + OpenAPI annotations):

- `apps/api/src/modules/platform/`: Tenants (`GET /api/v1/tenants`, `GET /api/v1/tenants/current`), Companies (`GET/POST/GET:id/PATCH:id /api/v1/companies`, `POST /api/v1/companies/:id/deactivate`), Branches (`GET/POST/GET:id/PATCH:id /api/v1/branches`, `POST /api/v1/branches/:id/deactivate`), Departments (`GET/POST/PATCH:id /api/v1/departments`, `POST /api/v1/departments/:id/deactivate`).
- `apps/api/src/modules/identity/`: Workspace (`/api/v1/me`, `/me/tenants`, `/me/companies`, `/me/branches`, `/me/permissions`), Users (`GET /api/v1/users`, `GET /api/v1/users/:id`, `POST /api/v1/users/:id/suspend`, `POST /api/v1/users/:id/activate`), Memberships (`POST /api/v1/memberships`, `POST /api/v1/memberships/:id/revoke`), Roles & Permissions (`GET/POST/PATCH:id /api/v1/roles`, `GET /api/v1/permissions`, `POST /api/v1/role-assignments`, `DELETE /api/v1/role-assignments/:id`), Invitations (`POST/GET /api/v1/invitations`, `POST /api/v1/invitations/:id/cancel`, `POST /api/v1/invitations/accept` with local capture email adapter).
- `apps/api/src/modules/audit/`: Security Audit Events (`GET /api/v1/security-audit-events` — read-only, scoped, cursor/offset paginated, zero mutation endpoints).

---

## 5. Verification Strategy (Stages H & I)

1. **Local Cryptographic JWKS Test Harness (Deterministic Real `jose` Verification):**
   - Local HTTP JWKS server serving real generated `ES256` + `RS256` keypairs (including live `kid` rotation!).
   - Exercises the exact production `SupabaseJwtVerifierService` code path — zero auth bypasses, zero test auth helpers reachable in production builds (`NODE_ENV=production` / `staging`).
   - Honestly reported as local cryptographic JWKS verification; hosted Supabase Auth & real MFA enrolment remain **pending Phase 03A**.
2. **Real PostgreSQL 17 Security Integration Suite (`tests/integration/phase03-iam-security.integration.test.ts`):**
   - Runs strictly under restricted `erp_app_runtime` (`NOSUPERUSER NOBYPASSRLS`) against Testcontainers PostgreSQL 17 migrated by non-superuser `erp_migrator`.
   - Verifies all Section 31 assertions: identity isolation, tenant/company/branch isolation, fail-closed absent scope, privilege escalation, suspended/deactivated/revoked lifecycles, expired/used/concurrent invitation acceptance, atomic membership+audit commits, pooled connection hygiene, and append-only `audit.security_events` tamper denial.
3. **Full NestJS + Fastify E2E Security Regression Suite (`tests/integration/phase03-api-e2e.integration.test.ts`):**
   - Real Fastify 5 + NestJS 12 + real Testcontainers PG 17 + local cryptographic JWKS server verifying every Section 32 check + automated route-registration audit confirming zero accidentally unprotected business endpoints.
4. **Full Section 37 Gate & Docker Verification:**
   - All existing 72 tests preserved/updated with justification + all new Phase 03 unit/integration/E2E tests passing (`0` skipped!), `0` lint/type/format errors, `0` prod audit vulnerabilities, both `api.Dockerfile` & `worker.Dockerfile` rebuilt and verified live.
