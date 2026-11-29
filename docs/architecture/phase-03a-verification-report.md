# Phase 03A — Hosted Supabase Integration & Identity Security Quality Gate Verification Report (Stage A + Stage B Complete)

> **Project:** Enterprise Travel Accounting ERP (`Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation`)
> **Date:** 29 November 2026
> **Stages Executed:** **Stage A (Local Security Audit, Remediation & Preparation) — COMPLETE** | **Stage B (Authorised Hosted Supabase Development Execution) — COMPLETE**
> **Verified Hosted Dev Project:** `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`, Region: `ap-southeast-1`, `$0 Free` — **DEVELOPMENT ONLY; NOT PRODUCTION READINESS**)
> **Phase 03 Local Checkpoint Commit:** `9cd2f6338366772b23abdedfcb6a3792e31b19fa` (`9cd2f63`)

---

## 1. Executive Summary & 11 Separate Final Readiness Verdicts

Phase 03A completed both Stage A (deep independent IAM security audit + remediation of all **7 confirmed defects** via forward-only Migration 05 and NestJS/package hardening) and Stage B (authorised provisioning and live end-to-end verification of the dedicated **`travel-accounting-erp-dev`** Free-tier Supabase project **`pnipvspmywinnbnwzhkf`**).

- **Local Automated Suite:** **100 passed, 0 failed, 0 skipped** (`69` unit/AST + `31` real Docker PG 17 & Fastify 5 E2E tests across 5 integration suites).
- **Hosted Smoke Suite (`pnpm test:hosted-smoke`):** **2 passed, 0 failed** strictly via `erp_app_runtime` over TLSv1.3 (`verify-full`).
- **Hosted Live End-to-End API / Auth / TOTP MFA / Revocation Suite:** **15/15 live scenario groups passed (`STAGE_B_LIVE_E2E_PASSED=true`)** against `https://pnipvspmywinnbnwzhkf.supabase.co` and `aws-1-ap-southeast-1.pooler.supabase.com:5432` with real Supabase-issued `ES256` JWTs and real Supabase TOTP MFA (`aal1` -> `aal2`).
- **Strict Scope & Cost Boundary:** `$0` Free tier only (zero paid add-ons/subscriptions); `Seri Mechan Smart School Management App` (`pkfvrkrfwrmtxeeaxzsg`) remained strictly untouched; zero real outbound emails sent; zero credentials exposed.
- **Honesty Disclaimer:** All hosted verification in Stage B targeted the **development** project (`travel-accounting-erp-dev`). Development tests do **NOT** constitute Staging or Production readiness (which require separate Supabase projects, custom SMTP domain verification, external backup/DR drills, production secret management, and Phase 04+ accounting/compliance controls).

### Separate Readiness Verdicts (All 11 Required Domains)

| #   | Readiness Domain                       | Classification                  | Verdict (Explicit Scope)                                                                                                                                                                                                                                                                                                                           |
| --- | -------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Local IAM security**                 | **IMPLEMENTED AND VERIFIED**    | **PASS** — All 7 Stage A findings remediated and verified on real PG 17 + Fastify 5 (`100/100` local automated tests, `0` failed, `0` skipped).                                                                                                                                                                                                    |
| 2   | **Hosted PostgreSQL**                  | **IMPLEMENTED AND VERIFIED**    | **PASS (DEVELOPMENT ONLY)** — `PostgreSQL 17.12` on `pnipvspmywinnbnwzhkf` (`aws-1-ap-southeast-1.pooler.supabase.com:5432`), `TLSv1.3` (`verify-full` + `prod-ca-2021.crt`), 5/5 migrations, 12 schemas, 15 tables, zero drift.                                                                                                                   |
| 3   | **Hosted database roles & privileges** | **IMPLEMENTED AND VERIFIED**    | **PASS (DEVELOPMENT ONLY)** — `erp_migrator` & `erp_app_runtime` (`NOSUPERUSER NOBYPASSRLS NOINHERIT`, `member_of_roles = {}`), Part A/B PG 17 default privilege lockdown, `0` grants for `PUBLIC`/`anon`/`authenticated`, all 8 runtime negative checks denied (`42501`).                                                                         |
| 4   | **Hosted Supabase Auth**               | **IMPLEMENTED AND VERIFIED**    | **PASS (DEVELOPMENT ONLY)** — Hardened settings (sign-up OFF, confirm email ON, min pwd 12, expiry `900s`, explicit localhost redirects), live password sign-in, `400 email_not_confirmed` rejection, `403 IDENTITY_NOT_PROVISIONED` for unmapped users, live session refresh. _(Admin-confirmed synthetic accounts do NOT prove email delivery.)_ |
| 5   | **Hosted JWT verification**            | **IMPLEMENTED AND VERIFIED**    | **PASS (DEVELOPMENT ONLY)** — Active `ES256` (`ECC P-256`, `kid: 19b705b9-f788-4728-ba3c-9d0f81c2e8fb`) live JWKS verified cryptographically by `jose`; missing/tampered tokens rejected (`401`).                                                                                                                                                  |
| 6   | **Hosted MFA**                         | **IMPLEMENTED AND VERIFIED**    | **PASS (DEVELOPMENT ONLY)** — Real Supabase TOTP enrolment, invalid code rejection (`422`), valid RFC 6238 verification (`aal1` -> `aal2`, `amr: ["totp","password"]`), `403 MFA_ASSURANCE_REQUIRED` -> `201/200` allowed, non-admin `aal2` still denied (`403`), refresh & clean unenrolment (`0` residual factors).                              |
| 7   | **Hosted tenant isolation**            | **IMPLEMENTED AND VERIFIED**    | **PASS (DEVELOPMENT ONLY)** — 14/15 tables `ENABLE + FORCE RLS` (+ read-only `platform.permissions`), missing-scope fail-closed (`0` rows), live cross-tenant/company/branch rejection (`403`), Data API `406` for both `anon` and authenticated JWTs, concurrent tenant isolation verified.                                                       |
| 8   | **Hosted transaction safety**          | **IMPLEMENTED AND VERIFIED**    | **PASS (DEVELOPMENT ONLY)** — Unified Prisma + native SQL shared `txid_current()` & atomic rollback, zero pooled GUC leakage, live concurrent last-admin `FOR UPDATE` locking & post-lock actor re-verification (`raceA: 200`, `raceB: 403 TENANT_MEMBERSHIP_SUSPENDED`).                                                                          |
| 9   | **Hosted invitation adapter**          | **IMPLEMENTED AND VERIFIED**    | **PASS (DEV ADAPTER / VERIFICATION ONLY)** — Live `/auth/v1/admin/users/:id` authoritative check verified (`EMAIL_NOT_VERIFIED`, `EMAIL_CHANGED_SINCE_TOKEN`, confirmed `true`), local-capture invite (`201`), mismatch (`403`), cancel (`200`), cancelled token (`410`); `/auth/v1/invite` reconciliation states verified locally.                |
| 10  | **Actual email delivery**              | **DEFERRED WITH JUSTIFICATION** | **DEFERRED** — Zero real outbound emails sent; custom SMTP is not configured or purchased under `$0` Free tier. Admin confirmation of synthetic `example.invalid` accounts is NOT proof of email delivery or user email ownership.                                                                                                                 |
| 11  | **Supabase Storage readiness**         | **PLANNED (BOUNDARY ONLY)**     | **NOT YET VERIFIED (DEFERRED TO PHASES 08–12)** — Private-bucket, server-only signed URL, and PostgreSQL metadata ownership architecture documented; no buckets provisioned or financial documents uploaded in Phase 03A.                                                                                                                          |

---

## 2. Phase 03 Local Checkpoint Commit Hash

- **Full Hash:** `9cd2f6338366772b23abdedfcb6a3792e31b19fa` (`9cd2f63`)
- **Commit Message:** `feat(identity): implement enterprise IAM, RBAC, organisation management and security auditing`
- **Baseline Integrity:** Phase 01 (`095c270`) and Phase 02 (`808eb07`) preserved unamended; zero GitHub pushes.

---

## 3–10. Local Security Audit, Confirmed Findings & Remediations (Stage A)

Full evidence, SQL matrices, and remediation code references are documented in [identity-security-review.md](../security/identity-security-review.md) and [session-revocation-policy.md](../security/session-revocation-policy.md):

1. **FINDING-01 (Critical — Cross-Tenant Suspension):** Revoked `UPDATE` on `platform.users` from `erp_app_runtime`; scoped `POST /api/v1/users/:id/{suspend,activate}` strictly to `platform.tenant_memberships.status` (`tenant_member.suspended`/`activated`); isolated global suspension to `POST /api/v1/platform/users/:id/{suspend,activate}` (`isPlatformAdmin` + `platform.tenant.manage` + MFA `aal2` + `platform.set_global_user_status`). **Verified locally AND live on hosted `pnipvspmywinnbnwzhkf`.**
2. **FINDING-02 (Critical — Unverified Email Trust):** Removed `|| Boolean(email)` bypass in `SupabaseJwtVerifierService`; implemented `SupabaseAuthAdminAdapter.verifyEmailOwnership` calling live `/auth/v1/admin/users/:id` (`email_confirmed_at`, non-banned, non-drifted email). **Verified locally AND live on hosted `pnipvspmywinnbnwzhkf`.**
3. **FINDING-03 (High — Invitation Escalation & Stale Acceptance):** Removed fabricated `identity.role.assign`; validated active orgs at creation; hardened `platform.accept_user_invitation` (Migration 05) to atomically revalidate active tenant/company/branch, active non-platform role, live inviter delegation authority, and suspended target membership guard. **Verified locally AND live on hosted `pnipvspmywinnbnwzhkf`.**
4. **FINDING-04 (Critical — Concurrent Last-Admin TOCTOU):** Serialized tenant-admin-affecting mutations via `SELECT id FROM platform.tenants WHERE id = $1::uuid FOR UPDATE` + post-lock live actor re-verification + atomic `countEffectiveTenantAdminsInTx`. **Verified locally AND live via concurrent mutual-suspension race on hosted `pnipvspmywinnbnwzhkf`.**
5. **FINDING-05 (High — Orphaned Roles & Parent Hierarchy Filtering):** Required active matching company/branch memberships before role assignment; cascaded role revocations; hardened `resolve_user_memberships` to filter by active parent hierarchy.
6. **FINDING-06 (Medium — Membership Resolution Boundary):** Enabled `ENABLE + FORCE RLS` on `platform.external_identities` (`14/15` tables now `FORCE RLS`; only read-only `platform.permissions` omits tenant RLS); restricted `resolve_user_memberships` strictly to `'supabase'` with deterministic GUC cleanup; added AST caller guardrail.
7. **FINDING-07 (Medium — Scope-Aware `users` RLS & Guard Hardening):** Tightened `platform.users` to scope-aware `FOR SELECT` (`tenant`/`company`/`branch`), restricted `tenant_memberships` writes to `tenant` scope, hardened `MfaAssuranceGuard`, and blocked `INVITATION_DELIVERY_MODE=local_capture` in staging/production.

---

## 11–27. Hosted Supabase Stage B Execution Evidence (`travel-accounting-erp-dev`)

- **11. Hosted Project Identification (Host-Verified):**
  - Project Name: `travel-accounting-erp-dev` | Project Reference: **`pnipvspmywinnbnwzhkf`** | URL: `https://pnipvspmywinnbnwzhkf.supabase.co`
  - Organisation: `smtkt3's Org` (`bzpmpkmihcvrgekiagpk`) | Region: `Southeast Asia (Singapore) — ap-southeast-1` | Plan: **`$0 Free` (`NANO`)**
  - Unrelated Project Isolated: `Seri Mechan Smart School Management App` (`pkfvrkrfwrmtxeeaxzsg`) — **STRICTLY UNTOUCHED**.
- **12. Remote Execution Approval Status:** Explicitly approved by user prior to Stage B execution; all operations remained strictly within approved scope and `$0` Free tier.
- **13. Selected Database Connection Strategy (Observed Live):**
  - Direct (`db.pnipvspmywinnbnwzhkf.supabase.co:5432`) verified **IPv6-only** (`DIRECT_IPv4: ENOTFOUND`, `DIRECT_IPv6: RESOLVED`).
  - **Supavisor Session Pooler (`aws-1-ap-southeast-1.pooler.supabase.com:5432`, username `<role>.pnipvspmywinnbnwzhkf`)** verified live over **`TLSv1.3` (`TLS_AES_256_GCM_SHA384`)** with `sslmode=verify-full` and official Supabase Root CA (`.certs/prod-ca-2021.crt`) for both Prisma Migrate (`erp_migrator`) and NestJS runtime (`erp_app_runtime`, `DATABASE_POOL_MAX=5`, `104.32 ms` readiness query latency).
- **14. Hosted Role Provisioning (PG 17.12 Verified):**
  - Executed `infrastructure/supabase/provision-hosted-roles.sql` Part A (`postgres`) + Part B (`erp_migrator`, avoiding PG 17 `ERROR 42501` with zero privilege expansion).
  - Verified `erp_migrator` & `erp_app_runtime` both `rolcanlogin=true, rolsuper=false, rolcreatedb=false, rolcreaterole=false, rolinherit=false, rolbypassrls=false, member_of_roles={}`.
- **15–16. Remote Migrations (5/5) & Catalog Audit:**
  - Applied ONLY the 5 approved forward-only migrations (`prisma migrate deploy` exit `0`, `prisma migrate status` = up to date, `prisma migrate diff` = `No difference detected`).
  - Verified 12/12 schemas owned by `erp_migrator`, 15/15 tables owned by `erp_migrator`, 14/15 `ENABLE + FORCE RLS` + read-only `platform.permissions`, `44` permissions / `15` system roles / `119` role-permission mappings, `0` grants for `PUBLIC`/`anon`/`authenticated`, all 5 `SECURITY DEFINER` functions owned by non-superuser `erp_migrator` with locked `search_path`, all 3 triggers active (`tgenabled = 'O'`), and all 8 runtime negative SQL checks denied with `42501`.
- **17. Data API Exposure Lockdown:** Exposed schemas confirmed `public`, `graphql_public` only; direct PostgREST queries against `platform.tenants` and `audit.security_events` returned **`HTTP 406`** for both `anon` publishable key and real authenticated `ES256` user JWT.
- **18–19. Live Supabase JWT & Hosted Auth:** See [hosted-auth-verification.md](../security/hosted-auth-verification.md) — `ES256` JWKS (`kid: 19b705b9-f788-4728-ba3c-9d0f81c2e8fb`, `900s` TTL), `401` on missing/tampered tokens, `400 email_not_confirmed` on unconfirmed account, `403 IDENTITY_NOT_PROVISIONED` on confirmed-unmapped account, `/api/v1/me*` and org hierarchy boundaries verified, session refresh verified (`200 OK`).
- **20. Hosted MFA (`aal1` -> `aal2`):** See [mfa-verification.md](../security/mfa-verification.md) — all 10 live TOTP steps verified end-to-end (`403 MFA_ASSURANCE_REQUIRED` -> invalid code `422` -> valid RFC 6238 code `aal2` -> `201`/`200` allowed -> non-admin `aal2` denied `403 COMPANY_SCOPE_REQUIRED` & `403 INSUFFICIENT_PERMISSIONS` -> refresh `aal2` -> clean unenrolment with `0` residual factors).
- **21. Hosted Session Revocation & Concurrency:** Unexpired auditor JWT immediately failed on Alpha (`403 TENANT_MEMBERSHIP_SUSPENDED`) while Beta stayed `200 OK`; Tenant Admin denied global suspension (`403`); anti-escalation blocked assigning `branch_manager` (`403 UNAUTHORIZED_DELEGATION`); revoked `company_admin` immediately lost `platform.branch.update` (`403` on `PATCH /branches/:id`); self-suspension denied (`409 SELF_SUSPENSION_PROHIBITED`); concurrent mutual admin suspension serialized cleanly (`raceA: 200`, `raceB: 403 TENANT_MEMBERSHIP_SUSPENDED`).
- **22–23. Hosted Invitation Adapter & Email Delivery:** Authoritative `/auth/v1/admin/users/:id` check verified live (`EMAIL_NOT_VERIFIED`, `EMAIL_CHANGED_SINCE_TOKEN`, confirmed `true`); local-capture invite (`201`), mismatch (`403`), cancel (`200`), cancelled token (`410`); **0 real outbound emails sent**; actual SMTP email delivery explicitly **DEFERRED WITH JUSTIFICATION**.
- **24–26. Hosted DB Isolation, Transaction Safety & Security Audit:** `pnpm test:hosted-smoke` (`2/2` passed) verified runtime least privilege, missing-scope fail-closed (`0` rows), tenant/company/branch isolation, unified Prisma+SQL shared `txid_current()` + rollback, concurrent tenant isolation, and zero GUC pool leak. Hosted `audit.security_events` captured all 13 verified actions (`auth.scope.denied`, `authz.mfa.denied`, `authz.permission.denied`, `company.created`, `company.deactivated`, `invitation.cancelled`, `invitation.created`, `role.assigned`, `role.revoked`, `role_assignment.denied`, `tenant_member.activated`, `tenant_member.suspend.denied`, `tenant_member.suspended`) with strict tenant isolation, zero leaked secrets/tokens, and append-only protection preserved (`83` Alpha + `5` Beta retained events).
- **27. Storage Readiness & Cleanup / Retention:** Storage remains **PLANNED (BOUNDARY ONLY)**. Post-test cleanup unenrolled all TOTP factors (`0` remaining across all 4 users) and removed temporary `SMK-MFA-CO` company while preserving `travel-accounting-erp-dev`, roles, 12 schemas, 5 migrations, synthetic dev orgs (`erp-dev-alpha`, `erp-dev-beta`), and append-only audit rows. **3-vs-4 Identity Discrepancy & Retention:** Four synthetic `example.invalid` identities were retained instead of the originally proposed three because keeping `Confirm email = ON` without forging claims required separating unconfirmed sign-in rejection (`dev.unconfirmed@example.invalid`) from valid-JWT unmapped rejection (`dev.unmapped@example.invalid`). Read-only verification confirmed all retained memberships (`dev.alpha.admin`, `dev.alpha.auditor` in Alpha `DEV-MY-01`/`DEV-KUL` and Beta `DEV-BETA-01`) remain in their intended `active` state; ownership, purpose, and dev-only retention policy are documented in [supabase-provisioning-runbook.md](../database/supabase-provisioning-runbook.md) Section 7.

---

## 28–30. Separate Local Regression, Hosted Verification & Dependency Security Results

- **28. Local Automated Regression Suite (Disposable Local Docker PG 17):** **100 passed, 0 failed, 0 skipped** (`69` unit/AST + `31` real PostgreSQL 17 & Fastify 5 integration/E2E tests).
- **29. Hosted Development Verification Suite (`travel-accounting-erp-dev` ONLY):**
  - `pnpm test:hosted-smoke` (`tests/hosted/phase03a-hosted-smoke.test.ts`): **2 passed, 0 failed** (re-verified post-cleanup in `2.42s`).
  - Live NestJS API + Supabase Auth + TOTP MFA + Revocation + Concurrency + Audit E2E run: **15/15 verification groups passed (`STAGE_B_LIVE_E2E_PASSED=true`)**.
- **30. Build, Quality, Docker, Dependency & Secret Security Checks:**
  - `pnpm install --frozen-lockfile`, `pnpm prisma:validate`, `pnpm build` (7/7), `pnpm typecheck`, `pnpm typecheck:root`, `pnpm lint` (`0` errors/warnings), `pnpm format:check` — all exit `0`.
  - Docker builds verified (`travel-erp-api:phase03a` + `travel-erp-worker:phase03a` `--smoke` exit `0`, production fail-fast on `local_capture`).
  - `pnpm audit --prod` = **0 vulnerabilities**; `pnpm audit --audit-level=high` = **0 high/critical**.
  - Secret scan: **0 tracked `.env*`/`.certs/` files, 0 secrets in tracked source/docs**; `AGENTS.md` strictly `< 24,000` bytes.

---

## 31–35. Remaining Risks, Deferred Features, Required User Actions, Phase 04 Prerequisites & Local Checkpoint Readiness

- **31. Remaining Risks & Production Gaps:**
  1. Development-only verification (`pnipvspmywinnbnwzhkf`, Free `NANO`) does not prove Staging or Production readiness; dedicated Staging/Production Supabase projects, automated PITR/backup drills, and load testing remain required before launch.
  2. Supabase Auth sign-out does not retroactively revoke unexpired access JWTs before `exp`; mitigated in ERP by `900s` access token TTL + 0-second authoritative PostgreSQL membership/role checks on every API call.
  3. Actual email delivery via custom SMTP (SPF/DKIM/DMARC) is unverified until Staging/Production mail provider setup.
  4. Cryptographic hash-chained off-site WORM audit archival remains planned for Phase 12.
- **32. Deferred Features (With Justification):** Custom SMTP email delivery (`$0` Free tier & domain DNS required), Supabase Storage private bucket provisioning & evidence upload (Phases 08–12), Transaction Pooler `6543` horizontal scale benchmarking (Staging/Pro tier), Railway/Cloudflare deployment (later deployment phase), and Phase 04 Chart of Accounts / Fiscal Periods (awaiting explicit Phase 04 authorisation).
- **33. Required User Actions:**
  1. Review this Phase 03A Stage A + Stage B completion report and confirm whether to commit the prepared Phase 03A local Git checkpoint (do not push to GitHub unless explicitly instructed).
  2. When ready to proceed, provide explicit authorisation for **Phase 04** (Financial Configuration & Chart of Accounts) and plan qualified Malaysian accountant sign-off on Gate B accounting policy items.
- **34. Phase 04 Accounting Prerequisites:** Documented in [phase-04-accounting-decision-register.md](../accounting/phase-04-accounting-decision-register.md) (`ACC-01` through `ACC-11`).
- **35. Local Git Checkpoint Status:** Repository formatted, verified, secret-scanned, and clean of untracked secrets (`.env.hosted-dev*` and `.certs/` strictly gitignored); prepared for the next local Git checkpoint without pushing to GitHub. **STOPPED AT PHASE 03A GATE — PHASE 04 NOT STARTED.**
