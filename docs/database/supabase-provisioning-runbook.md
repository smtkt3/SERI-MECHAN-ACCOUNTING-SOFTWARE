# Supabase Development Provisioning Runbook (`travel-accounting-erp-dev`)

> **Execution Status (Phase 03):** **PREPARED — NOT EXECUTED.** No remote Supabase project has been provisioned, connected to, migrated, or configured for Auth. Execute this runbook ONLY after explicit project-owner authorisation under **Phase 03A**.
> **Target Environment:** Isolated Development project (`travel-accounting-erp-dev`), Region: **Singapore (`ap-southeast-1`)** (closest low-latency region for Seri Mechan Travel Sdn. Bhd. in Malaysia). Maintain completely separate Supabase projects for Staging and Production.

---

## 1. Project Creation & PostgreSQL Baseline Verification

1. In Supabase Dashboard -> **New Project**:
   - Name: `travel-accounting-erp-dev`
   - Region: `Southeast Asia (Singapore) — ap-southeast-1`
   - Generate a high-entropy database administrator password (`postgres`) and store it exclusively in your password manager / secret vault (NEVER in Git, chat, or `.env.example`).
2. Confirm hosted PostgreSQL version (`>= 17.x`, matching local `postgres:17-alpine`):
   ```sql
   SELECT version();
   ```
3. Confirm TLS enforcement is enabled under **Project Settings -> Database -> SSL Configuration** (enforce SSL; download Supabase root CA certificate if using `sslmode=verify-full`).

---

## 2. Provisioning Least-Privilege Roles (Run Once via Admin SQL Editor / `psql` as `postgres`)

Do **NOT** grant `SUPERUSER`, `BYPASSRLS`, `CREATEDB`, `CREATEROLE`, or broad `public` write privileges to `erp_app_runtime` or `erp_migrator`. Generate distinct high-entropy passwords in your secret manager for each role:

```sql
-- Run ONCE as Supabase `postgres` administrator inside `travel-accounting-erp-dev`
-- Replace placeholders locally in your SQL terminal — NEVER commit real passwords.

CREATE ROLE erp_migrator
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS
  PASSWORD '<HIGH_ENTROPY_MIGRATOR_PASSWORD>';

CREATE ROLE erp_app_runtime
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS
  PASSWORD '<HIGH_ENTROPY_RUNTIME_PASSWORD>';

-- Grant database connect/create strictly to erp_migrator (needed to create the 12 ERP schemas)
GRANT CONNECT, CREATE, TEMP ON DATABASE postgres TO erp_migrator;
GRANT USAGE, CREATE ON SCHEMA public TO erp_migrator;

-- Grant minimal database access to erp_app_runtime (zero DDL, zero public access)
GRANT CONNECT, TEMP ON DATABASE postgres TO erp_app_runtime;

-- Lock down default privileges for future objects created by erp_migrator
ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator REVOKE ALL ON SEQUENCES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator REVOKE ALL ON FUNCTIONS FROM PUBLIC;
```

> **Supabase Managed Roles Guardrail:** Do **NOT** modify Supabase-managed `auth`, `storage`, `realtime`, or `extensions` schemas, and do **NOT** alter `supabase_admin`, `authenticator`, or `supabase_auth_admin` system roles.

---

## 3. Supabase Data API (PostgREST) Schema Protection

1. Navigate to **Project Settings -> Data API -> Exposed schemas**:
   - Confirm **NONE** of the 12 ERP schemas (`platform`, `config`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting`) are exposed.
   - Disable unused Data API exposure where not needed, or keep only empty `public` with zero ERP tables.
2. Confirm `anon` and `authenticated` roles hold **zero** privileges across all 12 ERP schemas (automatically reinforced by Migrations `20261128073100` and `20261128090100`).

---

## 4. Connection Architecture, IPv4/IPv6 & Connection Budgeting

| Consumer                                   | Env Variable          | Supabase Endpoint                                                         | Port   | Role                            | IPv4 / IPv6                              | Notes                                                                                                                     |
| ------------------------------------------ | --------------------- | ------------------------------------------------------------------------- | ------ | ------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **NestJS API & Worker Runtime**            | `DATABASE_URL`        | Supavisor Transaction Pooler (`aws-0-ap-southeast-1.pooler.supabase.com`) | `6543` | `erp_app_runtime.<project-ref>` | IPv4 & IPv6                              | Append `?pgbouncer=true&sslmode=verify-full`; uses `@prisma/adapter-pg` + `pg.Pool`; enforces `SET LOCAL` per transaction |
| **Prisma Migrate CLI (IPv6-capable host)** | `DIRECT_DATABASE_URL` | Direct Connection (`db.<project-ref>.supabase.co`)                        | `5432` | `erp_migrator`                  | IPv6 default (IPv4 paid add-on optional) | Append `?sslmode=verify-full`; NEVER port `6543`                                                                          |
| **Prisma Migrate CLI (IPv4-only CI/dev)**  | `DIRECT_DATABASE_URL` | Supavisor Session Pooler (`aws-0-ap-southeast-1.pooler.supabase.com`)     | `5432` | `erp_migrator.<project-ref>`    | IPv4 & IPv6                              | Supports advisory locks & prepared statements required by Prisma Migrate                                                  |

---

## 5. Supabase Auth & Security Configuration (Phase 03 Section 34)

Configure under **Authentication -> Settings / Providers / URL Configuration / JWT Signing Keys** ONLY after explicit authorisation:

1. **Approved Signing Keys (Asymmetric JWKS Mandatory):**
   - Enable **Asymmetric JWT Signing Keys** (`ES256` ECC P-256 preferred, or `RS256`).
   - Verify JWKS endpoint returns the active public key at `https://<project-ref>.supabase.co/auth/v1/.well-known/jwks.json`.
   - Do **NOT** rely on legacy symmetric `HS256` JWT secrets; NestJS `SupabaseJwtVerifierService` strictly enforces `algorithms: ['ES256', 'RS256']`.
   - Test signing-key rotation via Supabase's key-rotation workflow before staging/production go-live.
2. **JWT Issuer, Audience & Lifetimes:**
   - `SUPABASE_URL=https://<project-ref>.supabase.co`
   - `SUPABASE_AUTH_ISSUER=https://<project-ref>.supabase.co/auth/v1`
   - `SUPABASE_AUTH_AUDIENCE=authenticated`
   - Leave `SUPABASE_AUTH_JWKS_URL` unset (auto-derives HTTPS `${SUPABASE_URL}/auth/v1/.well-known/jwks.json`); in staging/production HTTPS is strictly enforced by `@erp/config`.
   - Set short access-token expiry (`<= 900s` / 15 minutes recommended for financial ERP; max `3600s`) so revoked Supabase sessions have minimal residual JWT lifetime alongside immediate PostgreSQL suspension checks.
3. **Email Verification, Invitations & Password Recovery:**
   - **Require email verification** (`Confirm email = ON`) — disable auto-confirm for production/staging!
   - Disable unrestricted public self-signup (`Allow new users to sign up = OFF` for closed B2B ERP onboarding; onboard via controlled admin invitation flows only).
   - Configure custom SMTP (e.g., Resend/SES/Postmark with SPF/DKIM/DMARC) for staging/production invitation & recovery emails; never use Supabase's rate-limited default mailer in production.
   - Configure password policy: minimum 12+ characters, mixed character classes, leaked-password protection enabled.
4. **Redirect URL Allowlist Restrictions:**
   - Set **Site URL** strictly to the exact environment frontend origin (e.g., `http://localhost:3000` for dev, `https://erp.serimechan.com` for production).
   - Restrict **Additional Redirect URLs** to explicit allowlisted callback paths (`/auth/callback`, `/auth/reset-password`, `/invitations/accept`) — NEVER use wildcard `*` or open redirect domains.
5. **Multi-Factor Authentication (MFA — TOTP):**
   - Enable **App Authenticator (TOTP)** under **Authentication -> Multi-Factor Authentication**.
   - Confirm verified MFA sessions emit `aal: "aal2"` in the signed Supabase access JWT.
   - Keep `MFA_ENFORCEMENT_MODE=enforced` (mandatory in `staging` and `production`) so sensitive admin/financial operations reject `aal1` tokens with `403 MFA_ASSURANCE_REQUIRED`.
6. **Administrative API Credential Restrictions:**
   - `SUPABASE_SERVICE_ROLE_KEY` (or secret server API key) is **strictly server-side** (Railway/GitHub Actions Secrets only), NEVER exposed in frontend `NEXT_PUBLIC_*` variables, NEVER committed to Git, and NEVER logged.
   - Isolate future hosted Supabase Auth Admin invitation calls behind a dedicated backend adapter with explicit workflow reconciliation states (`provider_sync_status`).
7. **Authentication Rate Limits:**
   - Configure Supabase Auth rate limits for sign-in attempts, token refreshes, password resets, MFA verification attempts, and invitation emails under **Authentication -> Rate Limits** alongside Fastify `@fastify/rate-limit` and Cloudflare edge WAF rules.

---

## 6. Secrets Management & First Authorised Migration Execution

1. Store `DATABASE_URL`, `DIRECT_DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_AUTH_ISSUER`, and server-only `SUPABASE_SERVICE_ROLE_KEY` exclusively in your secret manager.
2. Keep `SHADOW_DATABASE_URL` pointing strictly to a **local** Docker PostgreSQL host (never Supabase!).
3. Once explicitly authorised to migrate `travel-accounting-erp-dev`:
   ```powershell
   pnpm prisma:migrate:status
   pnpm prisma:migrate:deploy
   ```

---

## 7. Dedicated Phase 03A — Hosted Supabase Verification Plan (Pending Explicit Authorisation)

> **CRITICAL HONESTY BOUNDARY:** A local Phase 03 `PASS` verifies our real `jose` JWKS verifier, real PostgreSQL 17 RLS, and real Fastify API locally against a deterministic cryptographic JWKS server — it does **NOT** prove hosted Supabase Auth/MFA integration is live. Execute **Phase 03A** upon project-owner sign-off before declaring hosted IAM production-ready:

| Step | Phase 03A Verification Activity                                             | Pass Criterion                                                                                                                                                                             |
| ---- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | Provision `travel-accounting-erp-dev` (`ap-southeast-1`) & least-priv roles | `erp_migrator` & `erp_app_runtime` verified `NOSUPERUSER NOBYPASSRLS`; `anon`/`authenticated` hold 0 grants on 12 ERP schemas                                                              |
| 2    | Run `pnpm prisma:migrate:deploy` & `migrate status` as `erp_migrator`       | All 4 migrations applied cleanly; 15 system roles & 44 permissions present; zero drift                                                                                                     |
| 3    | Configure Supabase Asymmetric Signing Keys (`ES256`) & JWKS discovery       | `GET https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` returns `ES256` JWK; API `/health/ready` reports `database: up`                                                              |
| 4    | Controlled Dev Identity Provisioning (synthetic dev user ONLY)              | Create 2 synthetic dev users in hosted Supabase Auth; map via controlled admin workflow (no hardcoded passwords in repo)                                                                   |
| 5    | Live Hosted JWT Smoke Test                                                  | Acquire real hosted Supabase access JWT (`aal1`) -> `GET /api/v1/me` returns `200`; `POST /api/v1/companies` returns `403 MFA`                                                             |
| 6    | Real Hosted MFA (TOTP) Enrolment & `aal2` Upgrade Test                      | Enrol TOTP factor via Supabase Auth, challenge/verify -> JWT emits `aal: "aal2"` -> MFA-protected endpoints return `200`/`201`                                                             |
| 7    | Live JWKS Key-Rotation Rehearsal                                            | Rotate signing key in Supabase Dashboard -> verify zero-downtime acceptance of newly signed JWTs and rejection of retired keys                                                             |
| 8    | Hosted Account Suspension & Session Revocation Verification                 | Suspend user in ERP (`POST /api/v1/users/:id/suspend`) -> previously issued still-unexpired hosted JWT immediately returns `403`; verify Supabase session termination blocks token refresh |
| 9    | Hosted Invitation & Redirect URL Verification                               | Verify allowlisted redirect URLs work and arbitrary external redirect URLs are rejected by Supabase Auth                                                                                   |
