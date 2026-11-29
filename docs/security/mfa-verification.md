# Hosted Supabase MFA (TOTP) Enrolment & Enforcement Verification

> **Project:** Enterprise Travel Accounting ERP (`Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation`)
> **Phase:** Phase 03A Stage B (Section 20)
> **Verified Dev Target:** `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`, Development ONLY)
> **Local Enforcement Status:** **IMPLEMENTED AND VERIFIED** (`MfaAssuranceGuard` + `AuthorizationPolicyService` enforce `aal === 'aal2'` fail-closed; `MFA_ENFORCEMENT_MODE=enforced` locked in `staging`/`production`).
> **Hosted Supabase TOTP Status:** **VERIFIED END-TO-END IN DEVELOPMENT (`aal1` -> `aal2` -> unenrolment)** — real Supabase Auth `TOTP (App Authenticator)` + `Enhanced MFA Security` verified against live NestJS `MfaAssuranceGuard`.

---

## 1. Critical Distinction: End-User App MFA vs Supabase Dashboard MFA

- **Supabase Dashboard Account MFA** secures the developer/owner's login to `supabase.com/dashboard` (infrastructure control plane).
- **Supabase Auth App Authenticator MFA (TOTP)** secures ERP tenant users signing into the Travel Accounting ERP application and upgrades their signed `ES256` access JWT from `aal: "aal1"` to `aal: "aal2"` (`amr: ["totp", "password"]`).
- Phase 03A Stage B verified **Supabase Auth App Authenticator MFA (TOTP)** end-to-end against our real NestJS `MfaAssuranceGuard` using real Supabase-issued `ES256` access tokens.

---

## 2. Zero-Secret Handling Verification

During live Stage B execution, ZERO TOTP shared secrets (`totp.secret`), QR enrolment URIs (`otpauth://...`), 6-digit RFC 6238 verification codes, JWT strings, refresh tokens, or passwords were logged, printed to stdout/stderr, saved to disk, captured in `audit.security_events`, or committed to Git. All TOTP derivation ran strictly in ephemeral Node `node:crypto` memory.

---

## 3. 10-Step Stage B Hosted TOTP Verification Results (`pnipvspmywinnbnwzhkf`)

Executed cleanly against `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`) using synthetic `example.invalid` dev identities (`dev.alpha.admin@example.invalid` and `dev.alpha.auditor@example.invalid`):

| Step | Verification Scenario                                                                                                   | Observed Live Result (`pnipvspmywinnbnwzhkf`)                                                                                                                                                                                     | Stage B Status     |
| ---- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| 1    | Initial password sign-in (no TOTP factor enrolled yet)                                                                  | Supabase Auth issued signed `ES256` JWT (`kid: 19b705b9-f788-4728-ba3c-9d0f81c2e8fb`, `ttlSeconds: 900`) with `aal: "aal1"`                                                                                                       | **VERIFIED (DEV)** |
| 2    | Call sensitive MFA-protected `POST /api/v1/companies` with `aal1` Tenant Admin JWT                                      | Rejected **`403 MFA_ASSURANCE_REQUIRED`** + `authz.mfa.denied` recorded in hosted `audit.security_events`                                                                                                                         | **VERIFIED (DEV)** |
| 3    | Enrol TOTP factor (`POST /auth/v1/factors` `{ factor_type: "totp" }`)                                                   | `200 OK`; factor ID and ephemeral TOTP secret issued in-memory (never logged)                                                                                                                                                     | **VERIFIED (DEV)** |
| 4    | Create TOTP challenge (`POST /auth/v1/factors/:factorId/challenge`)                                                     | `200 OK`; active `challenge_id` returned                                                                                                                                                                                          | **VERIFIED (DEV)** |
| 5    | Submit deliberately invalid 6-digit TOTP code to `POST /auth/v1/factors/:factorId/verify`                               | Rejected **`422 mfa_verification_failed`** by hosted Supabase Auth; session remained `aal1`                                                                                                                                       | **VERIFIED (DEV)** |
| 6    | Compute valid RFC 6238 HMAC-SHA1 6-digit code in-memory & verify fresh challenge                                        | `200 OK`; Supabase Auth issued upgraded `ES256` JWT with **`aal: "aal2"`** and **`amr: ["totp", "password"]`**                                                                                                                    | **VERIFIED (DEV)** |
| 7    | Call sensitive MFA-protected `POST /api/v1/companies` and `POST /api/v1/companies/:id/deactivate` with `aal2` Admin JWT | **`201 Created`** (`SMK-MFA-CO`) and **`200 OK`** (`inactive`); `company.created` and `company.deactivated` recorded in audit log                                                                                                 | **VERIFIED (DEV)** |
| 8    | Enrol & verify TOTP for **non-admin** user (`dev.alpha.auditor@example.invalid` -> `aal2`) and call admin endpoints     | Tenant-wide `POST /api/v1/companies` rejected **`403 COMPANY_SCOPE_REQUIRED`**; in-scope `POST /api/v1/role-assignments` on `DEV-BETA-01` rejected **`403 INSUFFICIENT_PERMISSIONS`** (MFA `aal2` NEVER overrides scope or RBAC!) | **VERIFIED (DEV)** |
| 9    | Refresh `aal2` session (`POST /auth/v1/token?grant_type=refresh_token`)                                                 | `200 OK`; fresh rotated `ES256` JWT issued preserving **`aal: "aal2"`**                                                                                                                                                           | **VERIFIED (DEV)** |
| 10   | Unenrol both temporary TOTP factors (`DELETE /auth/v1/factors/:factorId`) & remove temporary `SMK-MFA-CO` smoke row     | Both factors deleted (`200 OK` via `user_aal2_token`); post-cleanup `/auth/v1/user` & Admin API confirmed **`0` residual factors** on all 4 synthetic users; `SMK-MFA-CO` removed while preserving append-only audit rows         | **VERIFIED (DEV)** |
