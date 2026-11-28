# Enterprise Identity, Authentication, Multi-Tenant Scope & Security Audit Architecture (Phase 03)

> **Scope:** Authoritative Phase 03 IAM, Authentication, Organisation Scope, Onboarding, MFA & Security Audit specification for the Enterprise Travel Accounting ERP (`Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation`).
> **Identity Boundary:** Supabase Auth is the sole identity provider. NestJS 12 + Fastify 5 + PostgreSQL 17 (`platform` & `audit` schemas) enforce all ERP profiles, memberships, scopes, permissions, MFA assurance policies, and security audit logging. Zero passwords or refresh tokens are stored in ERP tables.

---

## 1. Authentication Request Lifecycle (Diagram 1)

Every non-public request passes through an ordered 4-stage global deny-by-default NestJS guard pipeline (`JwtAuthenticationGuard` -> `ScopeResolutionGuard` -> `PermissionGuard` -> `MfaAssuranceGuard`) before reaching any controller or application use case:

```mermaid
sequenceDiagram
    autonumber
    participant Client as "Client / Future Next.js App"
    participant Fastify as "Fastify 5 HTTP Adapter"
    participant JwtGuard as "JwtAuthenticationGuard"
    participant JWKS as "Trusted Supabase JWKS (jose)"
    participant ScopeGuard as "ScopeResolutionGuard"
    participant PG as "PostgreSQL 17 (erp_app_runtime)"
    participant PermMfa as "PermissionGuard + MfaGuard"
    participant Slice as "Vertical-Slice Use Case"

    Client->>Fastify: HTTP Request + Bearer JWT + x-tenant/company/branch-id
    Fastify->>Fastify: genReqId / x-correlation-id + Helmet + CORS + RateLimit
    Fastify->>JwtGuard: Enter Global Guard #1
    JwtGuard->>JWKS: jwtVerify(ES256/RS256, iss, aud, exp, nbf, sub)
    JWKS-->>JwtGuard: VerifiedJwtIdentity (sub, email, aal, amr)
    JwtGuard->>ScopeGuard: Enter Global Guard #2
    ScopeGuard->>PG: SELECT platform.resolve_user_memberships('supabase', sub)
    PG-->>ScopeGuard: Active User + Memberships + Role Assignments
    ScopeGuard->>ScopeGuard: Verify active user, headers vs memberships & scopeLevel
    ScopeGuard->>PermMfa: Enter Global Guards #3 & #4
    PermMfa->>PermMfa: Deny-by-default permission + minScope + AAL2 MFA check
    PermMfa->>Slice: Dispatch with AuthenticatedRequestContext
    Slice->>PG: Unified Prisma+SQL Tx (SET LOCAL tenant/scope/company/branch/actor)
    PG-->>Client: Minimised DTO + x-correlation-id
```

---

## 2. Identity-Provider Integration & JWT Verification Strategy (Diagram 2)

- **Library:** `jose@6.2.18` (`createRemoteJWKSet` + `jwtVerify`), zero redundant JWT libraries.
- **Approved Algorithms:** Strictly asymmetric `ES256` and `RS256`. Unsigned (`alg: none`) and symmetric confusion (`HS256`) tokens are rejected.
- **Trusted Configuration Only:** JWKS URL (`SUPABASE_AUTH_JWKS_URL` or `${SUPABASE_URL}/auth/v1/.well-known/jwks.json`), `SUPABASE_AUTH_ISSUER`, and `SUPABASE_AUTH_AUDIENCE` come exclusively from validated server environment variables. Token-supplied `jku`/`x5u`/`iss` URLs are never trusted.
- **Key Caching & Rotation:** Bounded HTTP timeout (`SUPABASE_AUTH_JWKS_TIMEOUT_MS`, default `5000ms`), `cacheMaxAge: 300s`, automatic JWKS refresh on unknown `kid` rotation subject to cooldown.
- **Zero `user_metadata` Trust:** Editable identity-provider metadata is completely ignored for roles, tenants, companies, branches, or permissions.

```mermaid
flowchart LR
    subgraph IdP["Supabase Auth (Authoritative IdP)"]
        Login["Login / Password Recovery / Email Verification"]
        MFA["Supabase MFA TOTP (aal1 / aal2)"]
        Tokens["Short-Lived Signed Access JWT (ES256 / RS256)"]
        JWKS["/.well-known/jwks.json (Key Rotation via kid)"]
    end

    subgraph ERP["NestJS ERP Backend (Authorisation Authority)"]
        Verifier["SupabaseJwtVerifierService (jose)"]
        Resolver["TenantScopeResolutionService"]
        RBAC["@erp/permissions + AuthorizationPolicyService"]
        DB["PostgreSQL 17 (platform + audit schemas)"]
    end

    Login --> Tokens
    MFA --> Tokens
    Tokens -->|"Authorization: Bearer JWT"| Verifier
    JWKS -->|"HTTPS + Bounded Timeout"| Verifier
    Verifier -->|"Verified (provider, sub, email, aal)"| Resolver
    Resolver --> DB
    Resolver --> RBAC
    RBAC --> DB
```

---

## 3. Application User, External Identity & Lifecycle Model (Diagram 3)

- Users are anchored by an internal RFC 9562 UUIDv7 (`platform.users.id`) and mapped to one or more verified external identities (`platform.external_identities`, unique `(provider, subject)`).
- Email addresses are mutable contact metadata — NEVER the sole authoritative user key.
- Lifecycle states (`invited`, `active`, `suspended`, `deactivated`) are enforced on every protected request via authoritative PostgreSQL lookup. Suspended or deactivated accounts lose access immediately even while a previously issued Supabase JWT has not yet expired.
- Historical user records are never physically deleted (`DELETE` privilege revoked on `platform.users`).

```mermaid
erDiagram
    USERS {
        uuid id PK
        varchar display_name
        varchar primary_email
        varchar locale
        varchar timezone
        user_status status
        boolean is_platform_admin
        int version
    }
    EXTERNAL_IDENTITIES {
        uuid id PK
        uuid user_id FK
        varchar provider
        varchar subject
        varchar email_at_link
        external_identity_status status
    }
    USERS ||--o{ EXTERNAL_IDENTITIES : "authoritative (provider, subject) unique"
```

---

## 4. Multi-Tenant Organisation & Membership Hierarchy (Diagram 4)

A single global `platform.users` identity may belong to multiple tenants, multiple legal companies within a tenant, and specific operational branches — without duplicating the user profile. Every child membership enforces composite ownership foreign keys (`ON DELETE RESTRICT`) linking `(tenant_id, user_id, membership_id)` up the hierarchy.

```mermaid
erDiagram
    TENANTS ||--o{ COMPANIES : "owns"
    COMPANIES ||--o{ BRANCHES : "owns"
    COMPANIES ||--o{ DEPARTMENTS : "owns"
    BRANCHES ||--o{ DEPARTMENTS : "optional branch link"
    USERS ||--o{ TENANT_MEMBERSHIPS : "joins tenant"
    TENANTS ||--o{ TENANT_MEMBERSHIPS : "grants membership"
    TENANT_MEMBERSHIPS ||--o{ COMPANY_MEMBERSHIPS : "composite FK (tenant, user, tm_id)"
    COMPANIES ||--o{ COMPANY_MEMBERSHIPS : "composite FK (tenant, company)"
    COMPANY_MEMBERSHIPS ||--o{ BRANCH_MEMBERSHIPS : "composite FK (tenant, company, user, cm_id)"
    BRANCHES ||--o{ BRANCH_MEMBERSHIPS : "composite FK (tenant, company, branch)"
```

---

## 5. Company & Branch Access Scopes — Fail-Closed Model (Diagram 5)

Phase 03 hardens Phase 02 RLS by introducing explicit transaction-local `app.current_scope_level` (`'tenant' | 'company' | 'branch'`) alongside `app.current_tenant_id`, `app.current_company_id`, and `app.current_branch_id`:

- **Absent `x-company-id` NEVER grants tenant-wide access** to company-scoped or branch-scoped users (`403 COMPANY_SCOPE_REQUIRED` at API; `0 rows` at PostgreSQL RLS).
- **Absent `x-branch-id` NEVER expands branch-restricted access** to company-wide scope (`403 BRANCH_SCOPE_REQUIRED` at API; `0 rows` at PostgreSQL RLS).
- **Cross-company branch headers** (e.g., Company A1 + Company A2's branch) are rejected (`403 BRANCH_COMPANY_MISMATCH`) and additionally blocked by composite FKs.

```mermaid
flowchart TD
    Req["Authenticated User Request"] --> HasTenant{"Active Tenant Membership?"}
    HasTenant -->|"No"| Deny403["403 UNAUTHORISED_TENANT_SCOPE"]
    HasTenant -->|"Yes"| ReqBranch{"x-branch-id Supplied?"}
    ReqBranch -->|"Yes"| VerifyBranch["Verify Company + Branch Membership & DB Ownership"]
    VerifyBranch -->|"Mismatch / Unauthorised"| DenyBranch["403 UNAUTHORISED_BRANCH_SCOPE / BRANCH_COMPANY_MISMATCH"]
    VerifyBranch -->|"Authorised"| ScopeBranch["scopeLevel = 'branch' (strictly 1 branch)"]
    ReqBranch -->|"No"| ReqCompany{"x-company-id Supplied?"}
    ReqCompany -->|"Yes"| HasCompRole{"Tenant or Company-Tier Role for Company?"}
    HasCompRole -->|"Branch-Only User"| DenyBranchReq["403 BRANCH_SCOPE_REQUIRED (No Silent Expansion)"]
    HasCompRole -->|"Unauthorised Company"| DenyComp["403 UNAUTHORISED_COMPANY_SCOPE"]
    HasCompRole -->|"Yes"| ScopeComp["scopeLevel = 'company' (strictly 1 company)"]
    ReqCompany -->|"No"| HasTenantRole{"Explicit Active Tenant-Tier Role?"}
    HasTenantRole -->|"No"| DenyCompReq["403 COMPANY_SCOPE_REQUIRED (No Silent Widening)"]
    HasTenantRole -->|"Yes"| ScopeTenant["scopeLevel = 'tenant' (explicit tenant-wide scope)"]
```

---

## 6. Secure Non-Recursive Membership Resolution (Diagram 7)

Authentication occurs **before** `app.current_tenant_id` is established. To resolve memberships with **zero `BYPASSRLS`**, **zero superuser**, **zero unrestricted cross-tenant `SELECT`**, and **zero RLS recursion**:

1. `platform.external_identities` grants **zero direct privileges** to `erp_app_runtime`.
2. `platform.resolve_user_memberships(p_provider, p_subject)` is `SECURITY DEFINER`, `VOLATILE`, owned by non-superuser `erp_migrator` (`NOBYPASSRLS`), `SET search_path = pg_catalog, platform`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO erp_app_runtime`, schema-qualified, with zero dynamic SQL.
3. Inside the function, it resolves strictly the single `(p_provider, p_subject)` -> `v_user_id`, sets `app.current_auth_user_id = v_user_id` locally, reads ONLY that user's rows via narrow 1-hop acyclic `FOR SELECT` policies scoped strictly `TO erp_migrator`, returns empty membership arrays if user/identity is inactive, and clears `app.current_auth_user_id = ''` before returning.
4. Because `erp_app_runtime` is NOT a member of `erp_migrator`, forging `app.current_auth_user_id` in runtime SQL yields **0 rows**.

```mermaid
sequenceDiagram
    autonumber
    participant Guard as "ScopeResolutionGuard (erp_app_runtime)"
    participant Fn as "platform.resolve_user_memberships (SECURITY DEFINER erp_migrator)"
    participant ExtId as "platform.external_identities (No runtime grant)"
    participant RLS as "platform.* Tables (FORCE RLS + 1-hop TO erp_migrator)"

    Guard->>Fn: SELECT platform.resolve_user_memberships('supabase', verifiedSub)
    Fn->>ExtId: Lookup single (provider, subject) -> v_user_id
    alt Not Found
        Fn-->>Guard: NULL (fail closed)
    else Found
        Fn->>Fn: SET LOCAL app.current_auth_user_id = v_user_id
        Fn->>RLS: Query user + active memberships + active role assignments
        alt User Suspended / Identity Revoked
            Fn->>Fn: Clear app.current_auth_user_id = ''
            Fn-->>Guard: User status ONLY + empty [] memberships
        else Active
            Fn->>Fn: Clear app.current_auth_user_id = ''
            Fn-->>Guard: Minimum identity + membership + permission payload
        end
    end
```

---

## 7. Administrative Onboarding & Bootstrap (Diagram 9)

- **Zero public tenant-creation endpoint:** Ordinary authenticated users can NEVER create tenants or self-join an arbitrary tenant.
- **Database Grant Separation:** `erp_app_runtime` has `INSERT` and `DELETE` revoked on `platform.tenants`.
- **Controlled Local Development Bootstrap:** `pnpm db:seed:dev` and `pnpm db:bootstrap:dev-iam` execute strictly against local PostgreSQL hosts (`assertSafeLocalDatabaseUrl`) as `erp_migrator` (`DIRECT_DATABASE_URL`) via `platform.bootstrap_upsert_tenant_hierarchy` and `platform.bootstrap_upsert_user_access`, which enforce `session_user = 'erp_migrator'`, never hardcode passwords, and record `admin.bootstrap.provisioned` audit events.

```mermaid
sequenceDiagram
    autonumber
    participant Operator as "Local Developer / Authorised Ops CLI"
    participant Guard as "assertSafeLocalDatabaseUrl (Blocks staging/prod/remote)"
    participant Proc as "platform.bootstrap_upsert_* (erp_migrator ONLY)"
    participant DB as "platform.* + audit.security_events"

    Operator->>Guard: pnpm db:seed:dev && pnpm db:bootstrap:dev-iam
    Guard->>Guard: Reject staging/production or non-local host
    Guard->>Proc: Connect via DIRECT_DATABASE_URL (session_user = erp_migrator)
    Proc->>Proc: Verify session_user = 'erp_migrator'
    Proc->>DB: Idempotent upsert of synthetic tenants/companies/branches/users/roles
    Proc->>DB: Append audit.security_events ('admin.bootstrap.provisioned')
    DB-->>Operator: Structured JSON summary (zero passwords stored/logged)
```

---

## 8. User Invitation Lifecycle & Provider Separation (Diagram 10)

- Invitations store **only the SHA-256 hash** (`token_hash`) of a 256-bit opaque token — never the plaintext token.
- Invitation creation enforces the exact same delegation & privilege-escalation checks as direct role assignment.
- Local testing uses `LocalInvitationEmailAdapter` (in-memory capture; zero real outbound emails; zero remote Supabase user creation). `provider_sync_status` tracks explicit workflow state (`local_captured` locally; future hosted provider workflows will separate remote Supabase invitation calls from local DB commit via explicit reconciliation states).
- Acceptance executes atomically inside `platform.accept_user_invitation(...)` using `SELECT ... FOR UPDATE`, rejecting expired, cancelled, already-used, concurrent-duplicate, and mismatched-email attempts.

```mermaid
stateDiagram-v2
    [*] --> pending : "POST /api/v1/invitations (SHA-256 hash stored, local capture)"
    pending --> accepted : "POST /api/v1/invitations/accept (FOR UPDATE + verified JWT email match)"
    pending --> cancelled : "POST /api/v1/invitations/:id/cancel (Admin)"
    pending --> expired : "expires_at <= now() (Rejected on accept)"
    accepted --> [*] : "Single-use terminal (replay -> 409)"
    cancelled --> [*] : "Terminal (accept -> 410)"
    expired --> [*] : "Terminal (accept -> 410)"
```

---

## 9. MFA Assurance Enforcement & Session Security

- **Verified Claims Only:** `MfaAssuranceGuard` and `AuthorizationPolicyService` evaluate strictly `verifiedJwt.aal === 'aal2'` extracted AFTER `jose` cryptographic verification — never trusting frontend flags.
- **Protected Operations:** Critical Phase 03 operations (`platform.company.create`, `platform.company.deactivate`, `platform.branch.deactivate`, `identity.user.suspend`, `identity.membership.manage`, `identity.role.create`, `identity.role.update`, `identity.role.assign`) and reserved future financial operations (`accounting.period.reopen`, `finance.payment.approve`, `finance.payment.release`, `payroll.run.approve`, `payroll.run.release`, `finance.bank_account.manage`, `reporting.financial.export`) require `aal2`.
- **Environment Hardening:** `MFA_ENFORCEMENT_MODE` defaults to `'enforced'` and is strictly locked to `'enforced'` in `staging` and `production` (`env.schema.ts`).
- **Session Revocation Honesty:** Revoking a Supabase session does NOT automatically invalidate already-issued JWTs before `exp`. Short access-token lifetimes combined with authoritative per-request PostgreSQL checks on `platform.users.status`, `external_identities.status`, `*_memberships.status`, and `role_assignments.status` ensure suspended users and revoked roles are blocked immediately on the next request without indefinite Redis permission caching.

---

## 10. Security Audit Event Lifecycle (Diagram 11)

- Stored in append-only **`audit.security_events`** (`erp_app_runtime` granted **`SELECT, INSERT` ONLY**; zero `UPDATE`/`DELETE`, reinforced by `trg_security_events_append_only` trigger blocking mutations even for privileged sessions).
- **Dual Write Strategy:**
  - Successful admin mutations write inside the **exact same ACID transaction** (`recordInTransaction`), guaranteeing atomic rollback if the business change fails.
  - Denied/failure events (invalid JWT, scope denial, MFA denial, escalation denial) write on an **isolated standalone transaction** (`recordStandalone`) with sliding-window rate budgeting (`max 200 failures / 10s`) so security denials are preserved without risking audit-flood DoS.
- All metadata passes through mandatory sensitive-key redaction before persistence.

```mermaid
flowchart LR
    SuccessOp["Successful Admin Mutation"] -->|"Same Prisma Tx"| AuditTable["audit.security_events (Append-Only + FORCE RLS)"]
    DeniedOp["Auth / Scope / MFA / Escalation Denial"] -->|"Isolated Standalone Tx + Rate Budget"| Redact["Sensitive Key Redaction"]
    Redact --> AuditTable
    AuditTable -->|"UPDATE / DELETE"| Blocked["DENIED (Revoked Privileges + Trigger)"]
    AuditTable -->|"GET /api/v1/security-audit-events"| ScopedRead["Authorised Tenant/Company Read (security.audit.read)"]
```

---

## 11. Database Trust Boundaries (Diagram 12)

```mermaid
flowchart TD
    subgraph Untrusted["Untrusted Boundary"]
        Browser["Browser / API Client (JWT + Scope Headers)"]
        PostgREST["Supabase Data API (anon / authenticated — ZERO ERP Grants)"]
    end

    subgraph TrustedApp["Trusted Backend Boundary (NestJS 12 + Fastify 5)"]
        Guards["4-Stage Global Guards (JWKS + Scope + RBAC + MFA)"]
        AppLogic["Use Cases + AuthorizationPolicyService + @erp/permissions"]
    end

    subgraph Database["PostgreSQL 17 Role & RLS Boundary"]
        RuntimeRole["erp_app_runtime (NOSUPERUSER NOBYPASSRLS, Zero DDL, Zero DELETE on org/audit)"]
        DefinerProcs["Controlled SECURITY DEFINER Procs (owned by non-superuser erp_migrator)"]
        MigratorRole["erp_migrator (NOSUPERUSER NOBYPASSRLS, Schema Owner & Migrations Only)"]
        BootstrapAdmin["postgres (Local Init / Hosted Bootstrap ONLY — Never Runtime)"]
    end

    Browser --> Guards
    PostgREST -.->|"Blocked: REVOKE ALL on 12 Schemas"| Database
    Guards --> AppLogic
    AppLogic --> RuntimeRole
    RuntimeRole -->|"FORCE RLS (tenant/scope/company/branch)"| Database
    RuntimeRole -->|"EXECUTE ONLY"| DefinerProcs
    MigratorRole -.->|"prisma migrate deploy / local bootstrap CLI"| Database
```
