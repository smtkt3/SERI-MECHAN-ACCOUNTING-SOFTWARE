# RBAC, Permission Registry, Delegation & Segregation of Duties Governance (Phase 03)

> **Package:** `@erp/permissions` (`packages/permissions`) — mirrored 1:1 in PostgreSQL Migration `20261128090000_phase03_identity_org_rbac_audit`.
> **Authorisation Rule:** Business endpoints MUST evaluate granular **permission identifiers** and **authorised scope** — NEVER hardcode business logic to mutable role labels. Deny-by-default applies across all routes.

---

## 1. Role-Permission & Assignment Relationships (Diagram 6)

```mermaid
erDiagram
    PERMISSIONS {
        uuid id PK
        varchar code UK
        varchar module
        access_scope_level scope_level
        permission_sensitivity sensitivity
        boolean requires_mfa
        boolean requires_sod
        boolean is_implemented
    }
    ROLES {
        uuid id PK
        uuid tenant_id FK
        varchar code
        varchar name
        access_scope_level scope_level
        boolean is_system
        role_status status
    }
    ROLE_PERMISSIONS {
        uuid role_id PK,FK
        uuid permission_id PK,FK
    }
    ROLE_ASSIGNMENTS {
        uuid id PK
        uuid tenant_id FK
        uuid user_id FK
        uuid role_id FK
        access_scope_level scope_level
        uuid company_id FK
        uuid branch_id FK
        role_assignment_status status
    }
    PERMISSIONS ||--o{ ROLE_PERMISSIONS : "bound to"
    ROLES ||--o{ ROLE_PERMISSIONS : "contains"
    ROLES ||--o{ ROLE_ASSIGNMENTS : "assigned via"
```

---

## 2. Permission Evaluation Pipeline (Diagram 8)

Effective permissions are computed per request strictly from active `platform.role_assignments` whose scope covers the active `(tenantId, companyId, branchId)` and `scopeLevel`:

- At `scopeLevel = 'tenant'`: only `tenant`-scoped assignments apply.
- At `scopeLevel = 'company'`: `tenant`-scoped + matching `company`-scoped assignments apply (`branch`-only roles do NOT leak upwards).
- At `scopeLevel = 'branch'`: `tenant`-scoped + matching `company`-scoped + matching `branch`-scoped assignments apply.

```mermaid
flowchart TD
    Start["Verified Active Context (tenantId, companyId, branchId, scopeLevel)"] --> Gather["Union permissions from active role assignments covering active scope"]
    Gather --> RouteDecl{"Endpoint declares @RequirePermission?"}
    RouteDecl -->|"No (and not @Public / @AllowUnscopedAuth)"| DenyDefault["403 ENDPOINT_PERMISSION_NOT_DECLARED (Fail Closed)"]
    RouteDecl -->|"Yes"| ScopeCheck{"Actual scopeLevel >= @RequireMinScope?"}
    ScopeCheck -->|"No"| DenyScope["403 INSUFFICIENT_SCOPE"]
    ScopeCheck -->|"Yes"| PermCheck{"effectivePermissions.has(requiredPermission)?"}
    PermCheck -->|"No"| DenyPerm["403 INSUFFICIENT_PERMISSIONS"]
    PermCheck -->|"Yes"| MfaCheck{"MFA Required & Enforced & aal !== 'aal2'?"}
    MfaCheck -->|"Yes"| DenyMfa["403 MFA_ASSURANCE_REQUIRED"]
    MfaCheck -->|"No"| AppCheck["Application Use Case: AuthorizationPolicyService + Delegation/SoD Policy"]
    AppCheck -->|"Policy Violation"| DenyPolicy["403 / 409 Policy Denial + Standalone Audit Event"]
    AppCheck -->|"Approved"| Allow["Execute Unified Prisma+SQL Transaction + Atomic Audit Event"]
```

---

## 3. Reconciled 15 Canonical System Role Templates

All 15 system role templates (`is_system = true`, `tenant_id = NULL`) are protected against ordinary administrative modification at both the application policy layer (`evaluateRoleModificationPolicy`) and PostgreSQL `FORCE RLS` (`rls_roles_update_custom_only`):

| #   | Role Code              | Name                         | Scope Tier | Blueprint V2 Mapping                       | Key Phase 03 Permissions & SoD Boundaries                                                                                    |
| --- | ---------------------- | ---------------------------- | ---------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| 1   | `platform_super_admin` | Platform Super Administrator | `platform` | `PLATFORM_ADMIN`                           | `platform.tenant.read/manage`, `identity.role/permission.read`. **ZERO default access to subscriber financial records.**     |
| 2   | `tenant_admin`         | Tenant Administrator         | `tenant`   | Tenant governance                          | Full tenant org, company, branch, dept, user, custom role, invitation, and security audit admin. Cannot grant platform role. |
| 3   | `company_admin`        | Company Administrator        | `company`  | Legal-entity admin                         | Company-scoped branch, dept, user invite, membership, role assign, security audit read. Cannot cross companies or tenants.   |
| 4   | `finance_controller`   | Finance Controller           | `company`  | `FINANCE_CONTROLLER`                       | Org/dept + security audit read + reserved COA/period/journal/BSP approvals (MFA for period reopen).                          |
| 5   | `senior_accountant`    | Senior Accountant            | `company`  | Senior accounting                          | Org/dept read + reserved journal create/post/reverse & BSP reconciliation (SoD enforced).                                    |
| 6   | `accountant`           | Accountant                   | `company`  | `AR_AP_CLERK` (accounting)                 | Org/dept read + reserved journal draft, payment prep, BSP reconcile. Cannot approve own journals or release payments.        |
| 7   | `accounts_assistant`   | Accounts Assistant           | `company`  | `AR_AP_CLERK` (junior)                     | Org/dept read + reserved payment voucher drafting only.                                                                      |
| 8   | `treasury_officer`     | Treasury Officer             | `company`  | `TREASURY_DIRECTOR` (release)              | Org read + reserved payment release, bank account config, payroll release (separated from payment/payroll preparation).      |
| 9   | `cashier`              | Cashier                      | `branch`   | `CASHIER`                                  | Strictly branch-scoped read + reserved walk-in receipts/shifts. Cannot widen to company or approve own variances.            |
| 10  | `travel_ops_officer`   | Travel Operations Officer    | `branch`   | `SALES_TICKETING`                          | Strictly branch-scoped read + reserved bookings/ticketing ops. Zero GL posting rights.                                       |
| 11  | `hr_payroll_officer`   | HR and Payroll Officer       | `company`  | `HR_PAYROLL`                               | Org/dept read + reserved `payroll.run.prepare` ONLY (strictly separated from `payroll.run.approve` & `payroll.run.release`). |
| 12  | `branch_manager`       | Branch Manager               | `branch`   | Operational branch oversight               | Strictly branch-scoped branch read/update, dept read, reserved branch ops. Cannot access sibling branches.                   |
| 13  | `approving_officer`    | Approving Officer            | `company`  | `TREASURY_DIRECTOR` (independent approver) | Org read + reserved independent approvals (`journal.approve`, `payment.approve`, `bsp.approve`, `payroll.run.approve`).      |
| 14  | `external_auditor`     | External Auditor             | `company`  | `EXTERNAL_AUDITOR`                         | **Strictly READ-ONLY**: org, role/permission, `security.audit.read`, reserved `audit.evidence.read`. Zero write rights!      |
| 15  | `management_viewer`    | Management Viewer            | `company`  | Executive read-only viewer                 | **Strictly READ-ONLY**: org read + reserved `reporting.financial.export`. Zero write or admin rights.                        |

---

## 4. Complete Version-Controlled Permission Registry (44 Permissions)

PostgreSQL grants `erp_app_runtime` **`SELECT` ONLY** on `platform.permissions` — ordinary API callers can never invent arbitrary permission identifiers.

### 4.1 Phase 03 Implemented Permissions (25)

| Permission Code               | Module      | Scope    | Sensitivity | MFA | SoD | Status      | Description                                              |
| ----------------------------- | ----------- | -------- | ----------- | --- | --- | ----------- | -------------------------------------------------------- |
| `platform.tenant.read`        | tenants     | tenant   | low         | No  | No  | Implemented | View authorised tenant details and configuration         |
| `platform.tenant.manage`      | tenants     | platform | critical    | Yes | No  | Implemented | Provision and govern SaaS tenant lifecycle               |
| `platform.company.read`       | companies   | company  | low         | No  | No  | Implemented | View authorised legal company records                    |
| `platform.company.create`     | companies   | tenant   | high        | Yes | No  | Implemented | Create a new legal company within the tenant             |
| `platform.company.update`     | companies   | company  | medium      | No  | No  | Implemented | Update legal company metadata within authorised scope    |
| `platform.company.deactivate` | companies   | tenant   | critical    | Yes | No  | Implemented | Deactivate a legal company through controlled lifecycle  |
| `platform.branch.read`        | branches    | branch   | low         | No  | No  | Implemented | View authorised operational branch records               |
| `platform.branch.create`      | branches    | company  | medium      | No  | No  | Implemented | Create operational branches within a legal company       |
| `platform.branch.update`      | branches    | branch   | medium      | No  | No  | Implemented | Update operational branch details within scope           |
| `platform.branch.deactivate`  | branches    | company  | high        | Yes | No  | Implemented | Deactivate an operational branch via lifecycle           |
| `platform.department.read`    | departments | branch   | low         | No  | No  | Implemented | View organisational departments within authorised scope  |
| `platform.department.manage`  | departments | company  | medium      | No  | No  | Implemented | Create, update and deactivate company departments        |
| `identity.user.read`          | iam         | company  | medium      | No  | No  | Implemented | View application user profiles within authorised scope   |
| `identity.user.invite`        | iam         | company  | high        | No  | No  | Implemented | Create scoped user onboarding invitations                |
| `identity.user.suspend`       | iam         | tenant   | critical    | Yes | No  | Implemented | Suspend or reactivate application users within tenant    |
| `identity.membership.read`    | iam         | company  | medium      | No  | No  | Implemented | View tenant, company and branch memberships              |
| `identity.membership.manage`  | iam         | company  | critical    | Yes | No  | Implemented | Grant, suspend or revoke company and branch memberships  |
| `identity.role.read`          | iam         | company  | low         | No  | No  | Implemented | View system role templates and tenant custom roles       |
| `identity.role.create`        | iam         | tenant   | high        | Yes | No  | Implemented | Create custom tenant-scoped RBAC roles                   |
| `identity.role.update`        | iam         | tenant   | critical    | Yes | No  | Implemented | Update custom tenant roles and their permission sets     |
| `identity.role.assign`        | iam         | company  | critical    | Yes | No  | Implemented | Assign or revoke scoped RBAC roles subject to delegation |
| `identity.permission.read`    | iam         | company  | low         | No  | No  | Implemented | View the version-controlled permission registry          |
| `identity.invitation.read`    | iam         | company  | medium      | No  | No  | Implemented | List pending and historical user invitations in scope    |
| `identity.invitation.cancel`  | iam         | company  | high        | No  | No  | Implemented | Cancel pending user invitations within scope             |
| `security.audit.read`         | audit       | company  | high        | No  | No  | Implemented | Read scoped append-only security audit events            |

### 4.2 Reserved Future Financial & Compliance Permissions (19 — No Financial Endpoints in Phase 03)

| Permission Code               | Owning Module | Scope   | Sensitivity | MFA | SoD | Status   | Planned Phase |
| ----------------------------- | ------------- | ------- | ----------- | --- | --- | -------- | ------------- |
| `accounting.coa.manage`       | accounting    | company | high        | Yes | No  | Reserved | Phase 04      |
| `accounting.journal.create`   | accounting    | company | medium      | No  | Yes | Reserved | Phase 05      |
| `accounting.journal.approve`  | accounting    | company | high        | No  | Yes | Reserved | Phase 05      |
| `accounting.journal.post`     | accounting    | company | high        | No  | Yes | Reserved | Phase 05      |
| `accounting.journal.reverse`  | accounting    | company | critical    | Yes | Yes | Reserved | Phase 06      |
| `accounting.period.lock`      | accounting    | company | high        | No  | No  | Reserved | Phase 04      |
| `accounting.period.reopen`    | accounting    | company | critical    | Yes | Yes | Reserved | Phase 04      |
| `finance.payment.create`      | finance       | company | medium      | No  | Yes | Reserved | Phase 10      |
| `finance.payment.approve`     | finance       | company | critical    | Yes | Yes | Reserved | Phase 10      |
| `finance.payment.release`     | finance       | company | critical    | Yes | Yes | Reserved | Phase 10      |
| `finance.bank_account.manage` | finance       | company | critical    | Yes | Yes | Reserved | Phase 10      |
| `airlines.bsp.reconcile`      | airlines      | company | high        | No  | Yes | Reserved | Phase 09      |
| `airlines.bsp.approve`        | airlines      | company | critical    | Yes | Yes | Reserved | Phase 09      |
| `travel.order.manage`         | travel        | branch  | medium      | No  | No  | Reserved | Phase 08      |
| `payroll.run.prepare`         | payroll       | company | high        | No  | Yes | Reserved | Phase 11      |
| `payroll.run.approve`         | payroll       | company | critical    | Yes | Yes | Reserved | Phase 11      |
| `payroll.run.release`         | payroll       | company | critical    | Yes | Yes | Reserved | Phase 11      |
| `audit.evidence.read`         | audit         | company | high        | No  | No  | Reserved | Phase 12      |
| `reporting.financial.export`  | reporting     | company | high        | Yes | No  | Reserved | Phase 06 / 13 |

---

## 5. Delegation Restrictions & Segregation of Duties Contracts

1. **Privilege Escalation Prevention (`packages/permissions/src/delegation.ts`):**
   - Self-assignment / self-privilege escalation is always blocked (`SELF_PRIVILEGE_MODIFICATION_DENIED`).
   - Administrators can NEVER delegate permissions they do not hold (`UNAUTHORIZED_DELEGATION`).
   - Tenant administrators can NEVER create or assign `platform`-tier roles (`PLATFORM_PRIVILEGE_ESCALATION`).
   - Company administrators can NEVER assign roles outside their legal company or escalate to tenant scope.
   - Branch managers can NEVER escalate to company scope or cross sibling branches.
   - Protected system role templates (`is_system = true`) are immutable (`PROTECTED_SYSTEM_ROLE`).
   - Last active Tenant Admin lockout protection (`LAST_TENANT_ADMIN_LOCKOUT_PREVENTED`) blocks suspending or revoking the sole active tenant administrator.
2. **Foundational SoD Policy Contracts (`packages/permissions/src/sod.ts`):**
   - `evaluateMakerCheckerPolicy` (`makerUserId !== checkerUserId`)
   - `evaluatePaymentReleaseSeparationPolicy` (preparer != approver, preparer != releaser)
   - `evaluatePayrollApprovalSeparationPolicy` (preparer != approver != releaser)
   - `evaluatePeriodReopenIndependencePolicy` (independent approver + audited reason + MFA `aal2`)
   - `evaluateAuditorReadOnlyPolicy` (blocks all write operations for `external_auditor`)
   - **Deferred to Later Phases:** Full multi-level financial approval workflow engine and Malaysian currency approval thresholds remain uninvented pending accountant/director sign-off (Gate 2).
