# Phase 03A — Hosted Supabase Integration & Identity Security Quality Gate Plan

> **Project:** Enterprise Travel Accounting ERP (`Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation`)
> **Date:** 28 November 2026
> **Authorised Phase 03 Checkpoint Commit:** `9cd2f6338366772b23abdedfcb6a3792e31b19fa` (`9cd2f63`)
> **Target Hosted Development Project:** `travel-accounting-erp-dev` (Supabase Org: `smtkt3's Org` / `bzpmpkmihcvrgekiagpk`, Free Tier, Singapore `ap-southeast-1`)
> **Unrelated Existing Project (Strictly Prohibited — Never Touch):** `Seri Mechan Smart School Management App` (`pkfvrkrfwrmtxeeaxzsg`)

---

## 1. Two-Stage Execution Boundary

| Stage                                                                | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Authorisation Status                           |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| **Stage A — Local Security Audit, Remediation & Hosted Preparation** | Inspect Phase 03 implementation, create local Phase 03 Git checkpoint (`9cd2f63`), audit IAM / `resolve_user_memberships` / invitations / cross-scope administration / concurrent last-admin protection / 15-table RLS & privileges, remediate confirmed local security defects via forward-only Migration 05 + application hardening + regression tests, inspect Supabase org read-only, prepare hosted provisioning/bootstrap/smoke scripts & docs, and run full local regression + Docker builds. | **AUTHORISED & EXECUTED**                      |
| **Stage B — Hosted Supabase Development Execution**                  | Create `travel-accounting-erp-dev` (Free, Singapore), verify PostgreSQL version & connection endpoints, provision least-privilege `erp_migrator` & `erp_app_runtime` roles, apply Migrations 01–05 via `prisma migrate deploy`, verify 15-table RLS/grants & Data API lockdown, verify real `ES256`/`RS256` JWKS + real Supabase Auth login + real TOTP MFA (`aal1` -> `aal2`) + immediate suspension/revocation + hosted transaction safety + synthetic cleanup.                                    | **GATED — REQUIRES EXPLICIT STAGE B APPROVAL** |

---

## 2. Stage A Workstreams & Deliverables

1. **Authorised Local Phase 03 Git Checkpoint (Section 4):**
   - Verified 94-test baseline, zero secrets, clean ignore rules; committed locally at `9cd2f6338366772b23abdedfcb6a3792e31b19fa` (`feat(identity): implement enterprise IAM, RBAC, organisation management and security auditing`).
2. **Deep Local Identity & Database Security Audit + Remediations (Sections 6–10):**
   - **FINDING-01 (Critical):** Separated tenant-scoped membership suspension (`POST /api/v1/users/:id/{suspend,activate}`) from global Platform Admin user suspension (`POST /api/v1/platform/users/:id/{suspend,activate}`), revoked direct `UPDATE` on `platform.users` from `erp_app_runtime`, and added distinct tenant/company/branch revocation routes.
   - **FINDING-02 (Critical):** Removed `|| Boolean(email)` bypass in `SupabaseJwtVerifierService`; implemented `AuthoritativeIdentityVerifierPort` (`SupabaseAuthAdminAdapter`) verifying live `email_confirmed_at`, non-banned status, and non-drifted email via Supabase Auth Admin API (or strict `email_verified === true` locally).
   - **FINDING-03 (High):** Closed invitation delegation escalation bug (no longer fabricates `identity.role.assign`); validated active company/branch at invitation creation; hardened `platform.accept_user_invitation` (Migration 05) to atomically revalidate active tenant/company/branch, active role, live inviter status/membership/delegation authority, and suspended membership guard.
   - **FINDING-04 (Critical):** Closed concurrent last-admin TOCTOU races across suspension, tenant membership revocation, role assignment revocation, and custom admin role downgrade/deactivation using PostgreSQL row locks (`SELECT ... FROM platform.tenants FOR UPDATE`) + post-lock live actor re-verification (`AUTHORIZATION_REVOKED_CONCURRENTLY`).
   - **FINDING-05 (High):** Enforced matching active company/branch memberships in `assignRole`, cascaded role revocations when revoking memberships, and filtered `resolve_user_memberships` child orgs/roles strictly by active parent hierarchy.
   - **FINDING-06 (Medium):** Added `ENABLE + FORCE RLS` to `platform.external_identities`, restricted `resolve_user_memberships` strictly to `'supabase'`, and enforced AST architecture guardrails bounding SECURITY DEFINER callers.
   - **FINDING-07 (Medium):** Hardened `platform.users` to scope-aware `SELECT` RLS, restricted `tenant_memberships` writes to `tenant` scope, fixed `MfaAssuranceGuard` fallback, and prohibited `INVITATION_DELIVERY_MODE=local_capture` in staging/production.
3. **Hosted Supabase Preparation (Sections 11–25):**
   - Explicit project-target validation (`assertApprovedHostedProjectTarget`), local test isolation guard (`assertLocalTestEnvironmentIsolated`), strict root-CA TLS support (`DATABASE_SSL_ROOT_CERT_PATH`), Supabase-safe role provisioning template (`infrastructure/supabase/provision-hosted-roles.sql`), controlled hosted dev bootstrap CLI (`packages/database/src/seed/hosted-dev-bootstrap.ts`), hosted Supabase Auth Admin invitation adapter with explicit reconciliation states, and narrowly scoped non-destructive hosted smoke suite (`tests/hosted/phase03a-hosted-smoke.test.ts`).
4. **Accounting Phase Preparation (Section 29):**
   - Created `docs/accounting/phase-04-accounting-decision-register.md` separating technical DB design, configurable policies, and Gate B qualified Malaysian accountant approvals.
