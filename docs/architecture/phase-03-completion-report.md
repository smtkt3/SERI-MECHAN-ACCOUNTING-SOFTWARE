# Phase 03 — Enterprise Authentication, Multi-Tenancy, Company Management & Access Control Completion Report

> **Project:** Enterprise Travel Accounting ERP (`Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation`)
> **Phase:** Phase 03 (Prompts 03–04 in the 30-prompt granular implementation sequence)
> **Date:** 28 November 2026
> **Authorised Phase 02 Checkpoint Commit:** `808eb07d37481439f9e9432d9d7112d7a9119db8` (`808eb07` — `feat(database): implement Phase 02 PostgreSQL architecture, RLS and migrations`)
> **Phase 01 Verified Baseline Commit:** `095c2703b555f8ce6ddfb53bec62f80dd9b57614` (`095c270` — intact, unamended)
> **Local IAM Readiness Verdict:** **`PASS — Local identity and access management foundation verified.`**
> **Hosted Supabase Auth Readiness Verdict:** **`PENDING PHASE 03A — Hosted Supabase not yet provisioned, connected, or smoke-tested.`**

---

## 1. Executive Summary

Phase 03 implements the full production backend identity, multi-tenant organisation hierarchy, RBAC, privilege-escalation defense, Segregation of Duties (SoD) policy foundation, MFA assurance enforcement, local invitation onboarding, controlled administrative bootstrap, and append-only security audit event architecture on top of the verified Phase 01–02 foundation.

All **94 automated tests** (`67` unit/smoke/cryptographic-JWKS/AST + `27` real PostgreSQL 17 & live NestJS 12 + Fastify 5 E2E tests) pass with **0 failures, 0 skipped, 0 ESLint errors, 0 TypeScript errors, 0 Prettier violations, 0 production vulnerabilities, and 0 schema drift** across all 4 migrations executed strictly as non-superuser `erp_migrator`.

| Area / Feature                                                     | Honesty Classification                                            |
| ------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Phase 02 local Git checkpoint (`808eb07`)                          | **Implemented and verified**                                      |
| 12 new PostgreSQL identity/org/RBAC/audit tables (Migrations 3–4)  | **Implemented and verified** (real PG 17, non-superuser migrator) |
| Hardened fail-closed scope-level RLS (`tenant`/`company`/`branch`) | **Implemented and verified** (real PG 17 under `erp_app_runtime`) |
| Non-recursive zero-`BYPASSRLS` `resolve_user_memberships`          | **Implemented and verified** (real PG 17)                         |
| `jose@6.2.18` cryptographic `ES256`/`RS256` JWKS & key rotation    | **Implemented and verified** (local cryptographic JWKS server)    |
| `@erp/permissions` (44 permissions, 15 roles, delegation, SoD)     | **Implemented and verified** (unit + DB + E2E)                    |
| Global 4-stage deny-by-default guards + MFA `aal2` enforcement     | **Implemented and verified** (E2E route audit across 30+ routes)  |
| Tenants, Companies, Branches, Departments, Users, Roles, Audit API | **Implemented and verified** (real Fastify 5 + PG 17 E2E)         |
| Local single-use concurrent invitation workflow (local capture)    | **Implemented and verified** (`FOR UPDATE` concurrency verified)  |
| Controlled local synthetic bootstrap CLIs (`db:seed:dev`, IAM)     | **Implemented and verified** (`erp_migrator` session-restricted)  |
| Hosted Supabase Auth, real TOTP MFA enrolment & SMTP invitations   | **Planned / Pending Phase 03A** (requires explicit authorisation) |
| Full financial approval engine & monetary thresholds               | **Deferred with justification** (Phase 05–06+, Gate 2 sign-off)   |

---

## 2. Phase 02 Checkpoint Commit Hash

- **Commit Hash (Full):** `808eb07d37481439f9e9432d9d7112d7a9119db8`
- **Commit Hash (Short):** `808eb07`
- **Commit Message:** `feat(database): implement Phase 02 PostgreSQL architecture, RLS and migrations`
- **Baseline Integrity:** Phase 01 baseline (`095c270`) preserved untouched; zero remote repositories created; zero pushes to GitHub.

---

## 3. Final Repository Structure

```text
apps/api/src/
├── core/
│   ├── auth/                # SupabaseAuthConfigService (server-only JWKS/issuer/MFA config)
│   ├── authentication/      # SupabaseJwtVerifierService (jose), JwtAuthenticationGuard
│   ├── authorization/       # Decorators, PermissionGuard, MfaAssuranceGuard, AuthorizationPolicyService
│   ├── database/            # DatabaseLifecycleService (pg.Pool + Prisma 7 unified TX)
│   ├── security/            # SecurityAuditWriterService (in-tx + rate-bounded standalone)
│   └── tenancy/             # AuthenticatedRequestContext, TenantScopeResolutionService, ScopeResolutionGuard
└── modules/
    ├── health/              # Narrowly @Public() liveness & readiness probes ONLY
    ├── platform/            # Tenants, Companies, Branches, Departments (DDD/Vertical Slice)
    ├── identity/            # /me*, Users, Memberships, Roles, Permissions, RoleAssignments, Invitations
    └── audit/               # Read-only SecurityAuditController (GET /api/v1/security-audit-events)
packages/
├── config/                  # Hardened env schema (MFA_ENFORCEMENT_MODE, HTTPS JWKS guards)
├── contracts/               # API-first Zod contracts (auth, organisation, iam, headers)
├── database/                # Multi-file Prisma schema (platform/identity/audit), Migrations 01-04, bootstrap CLIs
├── observability/           # Pino redaction (extended for invitation/auth tokens) & correlation
└── permissions/             # NEW: Version-controlled registry, 15 role templates, delegation & SoD engine
docs/
├── architecture/            # phase-03-implementation-plan.md, phase-03-completion-report.md
├── database/                # Updated tenant-isolation-and-rls.md & supabase-provisioning-runbook.md (Phase 03A)
├── api/                     # Updated api-architecture-standards.md (Phase 03 endpoint matrix)
└── security/                # identity-and-access-architecture.md & rbac-permissions-and-sod-governance.md (12 Mermaid diagrams)
```

---

## 4. Database Models Created (12 New Tables Across `platform` and `audit`)

- **`platform.departments`** — Company-scoped with optional composite-FK branch link `(tenant_id, company_id, branch_id)`, optimistic `version`, `active|inactive`.
- **`platform.users`** — Global internal UUIDv7 identity (`invited|active|suspended|deactivated`), `is_platform_admin`, zero password/refresh-token columns.
- **`platform.external_identities`** — Authoritative unique `(provider, subject)` -> `users.id` (`RESTRICT`), **zero direct runtime grants**.
- **`platform.tenant_memberships`** — `(tenant_id, user_id)` unique, composite unique `(tenant_id, user_id, id)`.
- **`platform.company_memberships`** — Composite FKs to `companies(tenant_id, id)` and `tenant_memberships(tenant_id, user_id, id)`.
- **`platform.branch_memberships`** — Composite FKs to `branches(tenant_id, company_id, id)` and `company_memberships(tenant_id, company_id, user_id, id)`.
- **`platform.permissions`** — Global immutable reference registry (44 seeded rows), runtime **`SELECT` ONLY**.
- **`platform.roles`** — 15 protected system templates (`is_system = true`, `tenant_id = NULL`) + tenant-custom roles (`is_system = false`, `scope_level <> 'platform'`).
- **`platform.role_permissions`** — Composite PK `(role_id, permission_id)`, writable only on own-tenant custom roles.
- **`platform.role_assignments`** — Scoped user-role bindings with composite FKs, `CHECK` scope-column consistency, and integrity/anti-duplication trigger.
- **`platform.user_invitations`** — Single-use SHA-256 `token_hash`, explicit `provider_sync_status`, expiry, `pending|accepted|cancelled|expired`.
- **`audit.security_events`** — Append-only security audit log (`SELECT, INSERT` ONLY + immutability trigger blocking `UPDATE`/`DELETE`).

---

## 5. Migration Files (Phase 02 Untouched; 2 New Controlled Phase 03 Migrations)

1. `20261128073000_phase02_init_schemas_and_platform/migration.sql` (Phase 02 — untouched)
2. `20261128073100_phase02_rls_helpers_and_grants/migration.sql` (Phase 02 — untouched)
3. `20261128090000_phase03_identity_org_rbac_audit/migration.sql` (Phase 03 tables, enums, composite FKs, checks, indexes, 44 permissions & 15 system roles)
4. `20261128090100_phase03_identity_rls_helpers_and_grants/migration.sql` (Hardened fail-closed scope helpers, branch RLS, triggers, non-recursive `SECURITY DEFINER` procs, least-privilege runtime grants & revocations)

---

## 6. Identity Architecture

Supabase Auth is strictly the sole identity provider; NestJS + PostgreSQL govern internal profiles, memberships, scopes, permissions, lifecycle status, and security auditing. Users are anchored by internal UUIDv7 + unique `(provider, subject)` and never identified exclusively by mutable email addresses. Zero passwords or refresh tokens exist in ERP tables.

---

## 7. JWT Verification Implementation

`SupabaseJwtVerifierService` (`apps/api/src/core/authentication/supabase-jwt-verifier.service.ts`) uses `jose@6.2.18` (`createRemoteJWKSet` + `jwtVerify`) strictly against server-configured JWKS URL, issuer, and audience. Enforces `algorithms: ['ES256', 'RS256']` (rejecting `alg: none` and `HS256`), `iss`, `aud`, `exp`, `nbf`, non-empty `sub`, bounded timeouts (`SUPABASE_AUTH_JWKS_TIMEOUT_MS`), automatic `kid` rotation, and extracts `aal`/`amr` strictly after signature verification. Never trusts `user_metadata` or token-supplied `jku`.

---

## 8. Membership Resolution Mechanism

`platform.resolve_user_memberships(p_provider TEXT, p_subject TEXT)` is `VOLATILE`, `SECURITY DEFINER`, owned by non-superuser `erp_migrator` (`NOBYPASSRLS`), `SET search_path = pg_catalog, platform`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO erp_app_runtime`, schema-qualified with zero dynamic SQL. It resolves strictly the verified `(provider, subject)`, sets transaction-local `app.current_auth_user_id`, reads ONLY that user's rows via 1-hop acyclic `TO erp_migrator` RLS policies (returning empty membership arrays if inactive/revoked), and clears `app.current_auth_user_id` immediately before returning.

---

## 9. Role Templates

All **15 reconciled canonical system role templates** (`platform_super_admin`, `tenant_admin`, `company_admin`, `finance_controller`, `senior_accountant`, `accountant`, `accounts_assistant`, `treasury_officer`, `cashier`, `travel_ops_officer`, `hr_payroll_officer`, `branch_manager`, `approving_officer`, `external_auditor`, `management_viewer`) are seeded as `is_system = true`, `tenant_id = NULL`, mapped cleanly to Blueprint V2 SoD definitions, and protected from ordinary admin mutation.

---

## 10. Permission Registry

Version-controlled in `@erp/permissions` (`packages/permissions/src/registry.ts`) and seeded 1:1 in `platform.permissions` (`SELECT`-only for runtime): **25 implemented Phase 03 permissions** and **19 reserved future financial/travel/payroll/compliance permissions** (with owning module, scope level, sensitivity, MFA flag, SoD flag, and implementation status). No premature financial endpoints were added.

---

## 11. Effective Scope Model

Explicit 3-tier runtime database scope (`app.current_scope_level`: `'tenant' | 'company' | 'branch'`):

- Absent `x-company-id` NEVER grants tenant-wide access (`403 COMPANY_SCOPE_REQUIRED`; PostgreSQL RLS returns `0` rows).
- Absent `x-branch-id` NEVER expands branch-restricted access (`403 BRANCH_SCOPE_REQUIRED`; PostgreSQL RLS returns `0` rows).
- Effective permissions strictly union active role assignments covering the active `(tenantId, companyId, branchId)` at `scopeLevel` (branch-only permissions never leak upward to company scope).

---

## 12. Authorisation Guard Implementation

Global `APP_GUARD` pipeline in `CoreModule` (`JwtAuthenticationGuard` -> `ScopeResolutionGuard` -> `PermissionGuard` -> `MfaAssuranceGuard`) enforces deny-by-default across all routes (`@Public()` strictly limited to `/api/v1/health/live` and `/api/v1/health/ready`), reinforced inside every business use case by `AuthorizationPolicyService` so controller decorators are never the sole protection boundary.

---

## 13. Privilege Escalation Protection

Enforced simultaneously by `@erp/permissions` domain policies, NestJS use cases, and PostgreSQL RLS/triggers: blocks self-granting/self-suspension, cross-tenant role/membership assignment, tenant admin granting `platform` roles, company admin crossing companies or escalating to tenant scope, branch admin crossing branches or escalating to company scope, delegating unheld permissions, modifying protected `is_system` roles, and removing/suspending the last active Tenant Admin.

---

## 14. MFA Enforcement Status

- **Local Implementation & Verification:** **Implemented and verified** — `MfaAssuranceGuard` and `AuthorizationPolicyService` enforce verified JWT `aal === 'aal2'` on all MFA-marked operations; `MFA_ENFORCEMENT_MODE` defaults to `'enforced'` and is strictly locked to `'enforced'` in `staging`/`production` (verified failing startup if set to `advisory` in production container!).
- **Hosted Supabase TOTP Enrolment:** **Pending Phase 03A** (not yet tested against a live hosted Supabase project).

---

## 15. User Invitation Implementation

Implemented via `POST /api/v1/invitations`, `GET /api/v1/invitations`, `POST /api/v1/invitations/:id/cancel`, and `POST /api/v1/invitations/accept`: stores SHA-256 `token_hash` only, validates delegation rules on invited role/scope, captures outbound tokens locally via `LocalInvitationEmailAdapter` (zero real emails sent, raw token never returned in HTTP response or Pino logs), and executes single-use atomic acceptance via `platform.accept_user_invitation` (`SELECT ... FOR UPDATE`, verified JWT email binding, concurrent race protection).

---

## 16. Administrative Bootstrap Mechanism

Raw `INSERT`/`DELETE` on `platform.tenants` revoked from `erp_app_runtime`; zero public tenant-creation endpoints exist. Local synthetic development fixtures (`pnpm db:seed:dev` and `pnpm db:bootstrap:dev-iam`) are strictly environment-gated via `assertSafeLocalDatabaseUrl`, connect as `erp_migrator` (`DIRECT_DATABASE_URL`), execute `platform.bootstrap_upsert_*` (enforcing `session_user = 'erp_migrator'`), store zero passwords, and append `admin.bootstrap.provisioned` audit events.

---

## 17. User Lifecycle Management

Supports `invited`, `active`, `suspended`, and `deactivated` states with authoritative per-request PostgreSQL checks (no indefinite Redis permission caching). Suspended users' still-unexpired JWTs are immediately rejected (`403 USER_ACCOUNT_INACTIVE`); self-suspension (`409`) and last active Tenant Admin lockout (`409`) are blocked.

---

## 18–22. Organisation, User & Role Management Endpoints

- **18. Companies (`CompaniesController`):** `GET /api/v1/companies`, `POST /api/v1/companies` (`tenant` + MFA), `GET /api/v1/companies/:id`, `PATCH /api/v1/companies/:id` (optimistic `version`), `POST /api/v1/companies/:id/deactivate` (`tenant` + MFA + audit reason; never hard-deleted).
- **19. Branches (`BranchesController`):** `GET /api/v1/branches`, `POST /api/v1/branches`, `GET /api/v1/branches/:id`, `PATCH /api/v1/branches/:id`, `POST /api/v1/branches/:id/deactivate` (MFA + audit reason).
- **20. Departments (`DepartmentsController`):** `GET /api/v1/departments`, `POST /api/v1/departments`, `PATCH /api/v1/departments/:id`, `POST /api/v1/departments/:id/deactivate`.
- **21. Users, Workspace & Memberships (`MeController`, `UsersController`, `MembershipsController`, `InvitationsController`):** `GET /api/v1/me{,/tenants,/companies,/branches,/permissions}`, `GET /api/v1/users`, `GET /api/v1/users/:id`, `POST /api/v1/users/:id/{suspend,activate}`, `POST /api/v1/memberships`, `POST /api/v1/memberships/:id/revoke`, `GET/POST /api/v1/invitations`, `POST /api/v1/invitations/:id/cancel`, `POST /api/v1/invitations/accept`.
- **22. Roles & Permissions (`RolesController`, `PermissionsController`, `RoleAssignmentsController`):** `GET /api/v1/permissions`, `GET/POST /api/v1/roles`, `PATCH /api/v1/roles/:id`, `POST /api/v1/role-assignments`, `POST /api/v1/role-assignments/:id/revoke`.

---

## 23. Security Audit Event Implementation

Append-only `audit.security_events` with `SecurityAuditWriterService`: successful admin mutations commit atomically inside the active Prisma transaction; auth/scope/MFA/escalation denials commit on isolated, sliding-window rate-bounded (`200/10s`) standalone transactions with sensitive-key redaction. Read-only `GET /api/v1/security-audit-events` enforces `security.audit.read` and tenant/company RLS.

---

## 24. RLS Policies

`ENABLE + FORCE ROW LEVEL SECURITY` verified on all 13 tenant/company/branch/audit tables (`tenants`, `companies`, `branches`, `departments`, `users`, `tenant_memberships`, `company_memberships`, `branch_memberships`, `roles`, `role_permissions`, `role_assignments`, `user_invitations`, `audit.security_events`), governed by hardened fail-closed `matches_company_scope`, `matches_branch_scope`, and `matches_optional_org_scope`.

---

## 25. Database Privilege Verification

Verified against real PostgreSQL 17: `erp_app_runtime` is `NOSUPERUSER NOBYPASSRLS`, denied DDL, denied `_prisma_migrations`, denied `platform.external_identities`, denied `INSERT/DELETE` on `platform.tenants`, denied `DELETE` on org/identity tables, denied mutations on `platform.permissions` and system roles, denied `bootstrap_*` procs, and denied `UPDATE`/`DELETE` on `audit.security_events` (reinforced by trigger blocking even `postgres`).

---

## 26–30. Isolation, Authentication & Authorisation Test Results

- **26. Tenant Isolation:** **PASSED** — Verified across Prisma, raw SQL, and HTTP E2E (`phase02-database-security`, `phase03-iam-security`, `phase03-api-e2e`); Tenant A cannot view, modify, or assign Tenant B users, memberships, roles, invitations, departments, or audit events.
- **27. Company Isolation:** **PASSED** — Company A1 admin denied Company A2 (`403`), absent `x-company-id` denied (`403 COMPANY_SCOPE_REQUIRED` + `0` DB rows), cross-company branch FKs rejected.
- **28. Branch Isolation:** **PASSED** — Branch KUL manager sees strictly KUL, denied PEN-01 (`403`), absent `x-branch-id` denied (`403 BRANCH_SCOPE_REQUIRED` + `0` DB rows), cross-company branch mismatch rejected (`403 BRANCH_COMPANY_MISMATCH`).
- **29. Authentication Tests:** **PASSED (Local Cryptographic JWKS)** — Valid `ES256`/`RS256`, invalid sig, tampered payload, expired, future `nbf`, wrong `iss`/`aud`, `HS256`/`alg: none` confusion, unknown `kid`, live JWKS key rotation, invalid `sub`, and unconfigured fail-closed all verified.
- **30. Authorisation Tests:** **PASSED** — Automated OpenAPI route audit confirmed 30+ business routes reject unauthenticated access (`401`); MFA `aal1` vs `aal2`, delegation/escalation rejection, protected system role immutability, external auditor read-only enforcement, concurrent invitation acceptance, user suspension, and immediate role revocation all verified.

---

## 31. Complete Automated Test Counts

| Suite / Package                                                 | Passed | Failed | Skipped |
| --------------------------------------------------------------- | ------ | ------ | ------- |
| `@erp/config` (`env.schema.test.ts`)                            | 11     | 0      | 0       |
| `@erp/contracts` (`contracts.test.ts`)                          | 7      | 0      | 0       |
| `@erp/permissions` (`permissions.test.ts`)                      | 6      | 0      | 0       |
| `@erp/database` (`database.test.ts`)                            | 12     | 0      | 0       |
| `@erp/observability` (`observability.test.ts`)                  | 5      | 0      | 0       |
| `@erp/worker` (`worker-foundation.test.ts`)                     | 4      | 0      | 0       |
| `@erp/api` (`api-smoke.test.ts` + `jwt-verifier.test.ts`)       | 15     | 0      | 0       |
| AST Architecture Guardrails (`dependency-boundaries.test.ts`)   | 7      | 0      | 0       |
| Real PG 17: `postgres-foundation.integration.test.ts`           | 9      | 0      | 0       |
| Real PG 17: `phase02-database-security.integration.test.ts`     | 7      | 0      | 0       |
| Real PG 17: `phase03-iam-security.integration.test.ts`          | 5      | 0      | 0       |
| Real PG 17 + Fastify E2E: `phase03-api-e2e.integration.test.ts` | 6      | 0      | 0       |
| **TOTAL VERIFIED AUTOMATED TESTS**                              | **94** | **0**  | **0**   |

---

## 32. Migration Replay Results

Verified on clean PostgreSQL 17 Testcontainers strictly as non-superuser `erp_migrator`: all 4 migrations apply cleanly; second `prisma migrate deploy` reports `No pending migrations to apply`; `prisma migrate status` reports `Database schema is up to date`; `prisma migrate diff --from-config-datasource --to-schema ./prisma --exit-code` reports **`No difference detected`**.

---

## 33. Docker Verification Results

- **`travel-erp-api:phase03`** (`infrastructure/docker/api.Dockerfile`, `489 MB`):
  - Built cleanly via `turbo prune @erp/api --docker` (auto-including `@erp/permissions` & `jose@6.2.18`) + `pnpm deploy --prod --no-optional`.
  - Verified running strictly as non-root `erp` user with **0 devDependencies** (`vitest`, `eslint`, `typescript`, `testcontainers` absent).
  - Verified **fail-fast production guard**: launching container with `NODE_ENV=production` + `MFA_ENFORCEMENT_MODE=advisory` exits immediately with code `1`.
  - Verified live against migrated PostgreSQL 17 (`erp_app_runtime`, 4 migrations deployed as `erp_migrator`, `db:seed:dev` + `db:bootstrap:dev-iam` executed cleanly):
    - `GET /api/v1/health/live` -> `200 OK` (`httpAdapter: "fastify"`)
    - `GET /api/v1/health/ready` -> `200 OK` (`database.status: "up"`, `24.32ms`; `supabaseAuth.status: "configured"`)
    - `GET /api/docs` -> `404` (Swagger disabled by default in production)
    - `GET /api/v1/companies` (unauthenticated) -> `401 AUTHENTICATION_REQUIRED` (`application/problem+json`)
    - Graceful `SIGTERM` shutdown -> exit code **`0`**.
- **`travel-erp-worker:phase03`** (`infrastructure/docker/worker.Dockerfile`, `314 MB`):
  - Built cleanly and verified `WORKER_MODE=smoke` (`NODE_ENV=production` with valid env contract) -> exit code **`0`**.
- All temporary verification containers and networks removed (`docker ps -a` empty).

---

## 34. Dependency Security Results

- Added exact pinned runtime/dev dependency: `jose@6.2.18` (zero redundant JWT libraries; `@supabase/supabase-js` intentionally omitted until hosted admin calls are authorised).
- `pnpm audit --prod`: **0 vulnerabilities**.
- `pnpm audit --audit-level=high`: **0 high/critical vulnerabilities** (2 pre-existing moderate dev-only advisories under `testcontainers > archiver`).
- Secret scan: **247 files scanned, 0 `.env` files, 0 secret hits**.
- Antigravity rule-file caps: `AGENTS.md` = `19,388` B, `.agents/rules/*.md` <= `4,070` B (all strictly `< 24,000` B).

---

## 35–36. Hosted Supabase Provisioning & Identity-Provider Integration Status

- **35. Hosted Supabase Provisioning Status:** **NOT PROVISIONED / NOT EXECUTED** (zero remote DB connections, zero remote migrations, zero remote role changes, zero remote users created).
- **36. Actual Identity-Provider Integration Status:** Cryptographic JWKS verification was verified locally against a deterministic `ES256`/`RS256` JWKS server exercising the real production `jose` verifier. Real hosted Supabase Auth login, password recovery, TOTP MFA enrolment, SMTP invitations, and session revocation remain **Unverified — Pending Phase 03A**.

---

## 37–38. Outstanding Security Risks & Deferred Features

- **37. Outstanding Security Risks:**
  1. Hosted Supabase Auth/JWKS/MFA integration not yet verified against live Supabase cloud (`Phase 03A`).
  2. Revoking a Supabase session does not retroactively invalidate unexpired JWTs before `exp`; short access-token TTLs (`<= 15m`) are required in hosted Supabase config alongside our immediate PostgreSQL status checks.
  3. PostgreSQL append-only audit tables do not protect against a compromised infrastructure superuser; cryptographic hash-chaining + WORM off-site archival belong to Phase 12.
  4. Multi-instance Redis-backed rate limiting & distributed failure-audit budgeting will activate when Redis is provisioned in production.
- **38. Deferred Features (With Justification):**
  - Frontend UI screens (Phase 07).
  - Full multi-level financial approval engine & monetary thresholds (Phases 05–06+, Gate 2 accountant/director sign-off).
  - Pre-deactivation financial obligation checks for legal companies (Phase 05+ once GL/AR/AP/BSP exist).
  - Time-limited emergency Platform Admin support-access break-glass tickets (Phase 12/13 SaaS operations).
  - Hosted Supabase Auth Admin invitation sync adapter & real SMTP delivery (Phase 03A).

---

## 39–41. Required User Actions, Phase 03A Plan & Phase 04 Prerequisites

- **39. Required User Actions:**
  1. Review and authorise committing Phase 03 locally (and/or pushing to a private Git remote when ready).
  2. Decide whether to authorise **Phase 03A** (hosted Supabase `travel-accounting-erp-dev` provisioning + live Auth/MFA smoke tests) before or alongside **Phase 04** (Financial Configuration & Chart of Accounts).
  3. Schedule Gate B accounting sign-off (`MPERS` vs `MFRS`, financial year-end, COA numbering, rounding & FX policy) prior to Phase 04–05 financial rules.
- **40. Recommended Phase 03A Hosted Verification Plan:** Documented step-by-step in [supabase-provisioning-runbook.md](../database/supabase-provisioning-runbook.md) Section 7 (9-step verification covering `ap-southeast-1` provisioning, 3-role creation, 4-migration deploy, `ES256` JWKS check, real `aal1` -> TOTP `aal2` MFA verification, live JWKS rotation, immediate suspension enforcement, and redirect allowlist audit).
- **41. Phase 04 Prerequisites:** Explicit user authorisation to proceed to Phase 04 (Financial Configuration & Chart of Accounts in `config` & `accounting` schemas) and confirmation of company base precision & fiscal calendar requirements.

---

## 42. Final Readiness Verdict

- **Local Implementation & Verification Verdict:** **`PASS — Local identity and access management foundation verified.`**
- **Hosted Supabase Auth Readiness Verdict:** **`NOT YET VERIFIED — Hosted Supabase Auth, real TOTP MFA enrolment, and remote migrations remain pending explicit Phase 03A authorisation.`**
