# Session Revocation, Access Token Lifetime & Authorisation Consistency Policy

> **Project:** Enterprise Travel Accounting ERP (`Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation`)
> **Phase:** Phase 03A (Sections 9 & 22)
> **Authoritative Status:** **IMPLEMENTED AND VERIFIED LOCALLY** (Hosted Supabase session/refresh verification executes under Stage B after explicit approval).

---

## 1. Distinction Between Identity-Provider Sessions & ERP Authorisation Controls

In a stateless JWT architecture backed by Supabase Auth (`ES256`/`RS256` JWKS) and authoritative PostgreSQL RBAC, session revocation operates across **eight distinct layers**. Confusing them creates severe financial security bugs (for example, assuming `signOut()` alone immediately invalidates an already-issued JWT):

| Layer                                                                             | Where Enforced                                   | Effect on Existing Unexpired Access JWT (`exp` not yet reached)                                                                                                      | Effect on Refresh Token / New Sessions  |
| --------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| **1. Access Token Expiration (`exp`)**                                            | NestJS `jose` verifier                           | Rejected immediately once `now > exp + clockToleranceSec`                                                                                                            | Client must present valid refresh token |
| **2. Refresh Token Revocation**                                                   | Supabase Auth (`auth.sessions`)                  | **Does NOT retroactively revoke** already-issued access JWTs                                                                                                         | Blocks minting new access tokens        |
| **3. User Sign-Out (`scope: local/global`)**                                      | Supabase Auth                                    | **Does NOT retroactively revoke** already-issued access JWTs until `exp`                                                                                             | Revokes session(s) and refresh token(s) |
| **4. Session Termination (Admin/Logout)**                                         | Supabase Auth                                    | Existing JWT stays cryptographically valid until `exp` unless ERP blocks the user/membership                                                                         | Blocks refresh and invalidates session  |
| **5. Identity-Provider User Suspension (`banned_until`)**                         | Supabase Auth                                    | Existing JWT stays cryptographically valid until `exp` (except endpoints calling authoritative Admin API, e.g., invitation acceptance)                               | Blocks sign-in and refresh immediately  |
| **6. Application Global User Suspension (`platform.users.status = 'suspended'`)** | NestJS + PostgreSQL (`resolve_user_memberships`) | **IMMEDIATELY BLOCKED (`403 USER_ACCOUNT_INACTIVE`)** on the very next HTTP request, even with a cryptographically valid unexpired JWT                               | Blocked across all tenants              |
| **7. Tenant / Company / Branch Membership Revocation or Suspension**              | NestJS + PostgreSQL                              | **IMMEDIATELY BLOCKED (`403 TENANT_MEMBERSHIP_SUSPENDED` / `UNAUTHORISED_*_SCOPE`)** in the affected tenant/company/branch only; unrelated tenants remain unaffected | Immediate on every request              |
| **8. Role Assignment Revocation / Role Downgrade**                                | NestJS + PostgreSQL                              | **IMMEDIATELY BLOCKED (`403 INSUFFICIENT_PERMISSIONS` / `403 AUTHORIZATION_REVOKED_CONCURRENTLY`)** on the next request and inside concurrent locked transactions    | Immediate on every request              |

---

## 2. Core ERP Enforcement Invariants

1. **Zero Indefinite Permission Caching:**
   - NestJS resolves authoritative user status, tenant/company/branch memberships, and active role assignments from PostgreSQL on every protected request via `platform.resolve_user_memberships('supabase', verifiedJwt.authUserId)`.
   - Indefinite Redis/in-memory permission caches are **prohibited** for financial and administrative authorization.
2. **Short Access-Token Lifetime (`<= 900s` Recommended):**
   - Hosted Supabase Auth **JWT Expiry** should be configured to **`900` seconds (15 minutes)** (maximum acceptable `3600s` in development, never multi-day) so any Supabase-side sign-out or IdP ban leaves minimal residual JWT validity window, while ERP PostgreSQL checks provide **0-second revocation latency** for application suspension, membership revocation, and role revocation.
3. **Sensitive-Operation Requirements:**
   - Critical administrative & future financial actions (company creation/deactivation, branch deactivation, user/membership suspension & revocation, role creation/update/assignment/revocation, global user lifecycle, journal reversal, period reopen, payment approval/release, BSP approval, payroll approval/release) require:
     - Verified asymmetric JWT (`ES256` / `RS256`),
     - Verified MFA assurance level `aal === 'aal2'` (`MFA_ENFORCEMENT_MODE=enforced`, strictly non-disableable in `staging`/`production`),
     - Authoritative active PostgreSQL user + membership + permission check, and
     - For concurrent administrative/financial state changes: **in-transaction re-verification under PostgreSQL row-level locking**!

---

## 3. Authorisation Consistency Guarantees for Future Financial Posting & Payment Workflows (Phase 05–11)

Phase 03A closed concurrent permission-revocation races for administrative operations using `SELECT id FROM platform.tenants WHERE id = $1::uuid FOR UPDATE` followed by live post-lock actor re-verification. Future financial modules MUST enforce the same pattern:

1. **Journal Posting, Period Locking & Reversals (Phases 04–06):**
   - Acquire the company calendar advisory lock first, then lock the target `accounting.accounting_periods` row (`FOR SHARE` when posting; `FOR UPDATE` when locking/closing) inside the single `executeUnifiedPrismaTenantTransaction` boundary.
   - Re-verify inside the transaction (prior to writing posted ledger lines) that the actor still holds active `accounting.journal.post` / `accounting.journal.reverse` permission in `(tenant_id, company_id)`, is NOT the same user who prepared the journal when maker-checker SoD applies (`maker_user_id <> approver_user_id`), and holds verified `aal2` where required.
2. **Payment Approval, Bank Release, Payroll Release & BSP Remittance (Phases 09–11):**
   - Lock the target payment voucher / payroll run / BSP remittance batch (`SELECT ... FOR UPDATE`) inside the transaction.
   - Re-verify live active user/membership/permission status inside the transaction after acquiring the lock, enforce strict 3-way SoD (`preparer_id <> approver_id <> releaser_id`), enforce unique idempotency keys, and require verified `aal2` MFA assurance (and recent authentication `iat` window enforcement for high-value treasury release once configured in Phase 10).
