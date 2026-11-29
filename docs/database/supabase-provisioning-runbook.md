# Supabase Development Provisioning Runbook (`travel-accounting-erp-dev`)

> **Execution Status (End of Phase 03A Stage B):** **EXECUTED AND VERIFIED (DEVELOPMENT ONLY).**
> **Provisioned Dedicated Dev Project:** `travel-accounting-erp-dev` | Project Reference: `pnipvspmywinnbnwzhkf` | Organisation: `smtkt3's Org` (`bzpmpkmihcvrgekiagpk`) | Region: `Southeast Asia (Singapore) — ap-southeast-1` | Plan: **Free (`$0`, `NANO` compute)** | PostgreSQL: **`17.12` (`17.12.0.002`)**.
> **Unrelated Project Isolation:** `Seri Mechan Smart School Management App` (`pkfvrkrfwrmtxeeaxzsg`) remained strictly untouched throughout Stage A and Stage B.
> **Environment Scope:** Development only — separate Supabase projects remain mandatory for Staging and Production.

---

## 1. Provisioned Project & PostgreSQL Baseline (Verified in Stage B)

- **Project Name:** `travel-accounting-erp-dev`
- **Project Reference (`SUPABASE_PROJECT_REF`):** `pnipvspmywinnbnwzhkf`
- **Project URL (`SUPABASE_URL`):** `https://pnipvspmywinnbnwzhkf.supabase.co`
- **PostgreSQL Engine:** `PostgreSQL 17.12 on aarch64-unknown-linux-gnu` (`17.12.0.002`), Supabase Auth `2.199.0`, PostgREST `17.1`.
- **SSL Enforcement:** `Enforce SSL on incoming connections` = **ENABLED**. Official Supabase Root CA bundle (`prod-ca-2021.crt`, `1,367` bytes) stored strictly in gitignored `.certs/prod-ca-2021.crt` (never committed).
- **Verified TLS Cipher:** Both `erp_migrator` and `erp_app_runtime` verified via `pg_stat_ssl` over **`TLSv1.3` (`TLS_AES_256_GCM_SHA384`)** with `sslmode=verify-full` and `DATABASE_SSL_ROOT_CERT_PATH`.

---

## 2. Database Connection Strategy Evaluation & Verified Selection (Section 13)

Actual connection endpoints supplied by `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`) were inspected and verified live (note the assigned cluster hostname is **`aws-1-ap-southeast-1.pooler.supabase.com`**, not `aws-0-...`):

| Connection Method                | Actual Verified Endpoint & Port                 | Username Format                                                              | IPv4 / IPv6 Observed                                       | Prepared Statements & `SET LOCAL`                                                                                                                                | Verified Role & Rationale                                                                                                                                                                             |
| -------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Direct Connection**            | `db.pnipvspmywinnbnwzhkf.supabase.co:5432`      | `erp_migrator` / `erp_app_runtime`                                           | **IPv6-only** (`DIRECT_IPv4: ENOTFOUND`, `IPv6: RESOLVED`) | Full support (`SET LOCAL`, advisory locks, prepared statements)                                                                                                  | Usable on IPv6-capable hosts/CI without paid IPv4 add-on; unavailable from IPv4-only dev networks.                                                                                                    |
| **Supavisor Session Pooler**     | `aws-1-ap-southeast-1.pooler.supabase.com:5432` | `erp_migrator.pnipvspmywinnbnwzhkf` / `erp_app_runtime.pnipvspmywinnbnwzhkf` | **IPv4 + IPv6 (Free)**                                     | Full session & transaction support (prepared statements, `SET LOCAL`, Prisma Migrate advisory locks)                                                             | **VERIFIED & SELECTED PRIMARY** for both Prisma Migrate (`DIRECT_DATABASE_URL`) and persistent NestJS runtime (`DATABASE_URL`, `DATABASE_POOL_MAX=5`, `TLSv1.3 verify-full`, `~104 ms` ping from MY). |
| **Supavisor Transaction Pooler** | `aws-1-ap-southeast-1.pooler.supabase.com:6543` | `erp_app_runtime.pnipvspmywinnbnwzhkf`                                       | IPv6 default on dashboard; requires `?pgbouncer=true`      | `SET LOCAL` safe only inside explicit `BEGIN ... COMMIT` (`executeUnifiedPrismaTenantTransaction` / `withTenantTransaction`). **PROHIBITED** for Prisma Migrate. | **Deferred Future Scale Path** for multi-replica horizontal scaling under Pro/Team tiers once evaluated on staging/prod infrastructure.                                                               |

### Mandatory TLS & Pooler Guardrails

- **Strict TLS Verification Always On:** Non-local connections ALWAYS enforce `rejectUnauthorized: true` (`sslmode=verify-full` + official Supabase root CA via `DATABASE_SSL_ROOT_CERT_PATH` or `sslrootcert`). Never disable TLS (`sslmode=disable` / `no-verify` is rejected by `@erp/config` and `@erp/database`).
- **Connection Timeout Budgets:** API (`connect=5s`, `statement=15s`, `query=20s`, `idle=30s`), Readiness (`3s`), Worker (`statement=120s`, `query=130s`).
- **Free NANO Connection Budget:** Allocate `DATABASE_POOL_MAX=5` for API and `2` for Worker (`<= 7` runtime connections + `1` transient CLI migration connection), well within Free `NANO` headroom.

---

## 3. Hosted Least-Privilege Database Role Provisioning (Verified on PG 17.12)

Use **`infrastructure/supabase/provision-hosted-roles.sql`** (NEVER run local Docker `init-roles.sql` unchanged against hosted Supabase — local `REVOKE ALL ON SCHEMA public FROM PUBLIC` would break Supabase-managed roles!).

### Verified PostgreSQL 17 Hosted Nuance (Part A + Part B Split)

On hosted Supabase PostgreSQL `17.12`, the managed `postgres` role is **non-superuser** (`rolsuper = false`). PostgreSQL 16/17 rejects `ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator ...` when executed by `postgres` (`ERROR 42501: permission denied to change default privileges`) unless `postgres` holds membership on `erp_migrator`. Rather than expanding privileges, we execute a clean two-part split with **zero privilege expansion**:

- **Part A (executed once as `postgres` in SQL Editor):** Creates `erp_migrator` and `erp_app_runtime` (`LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`, `member_of_roles = {}`), grants `CONNECT, CREATE, TEMP ON DATABASE postgres` + `USAGE, CREATE ON SCHEMA public` to `erp_migrator`, and grants `CONNECT, TEMP ON DATABASE postgres` ONLY to `erp_app_runtime`.
- **Part B (executed once connected directly as `erp_migrator` over TLSv1.3 before `prisma migrate deploy`):** Executes `ALTER DEFAULT PRIVILEGES FOR ROLE erp_migrator REVOKE ALL ON TABLES/SEQUENCES/FUNCTIONS FROM PUBLIC, anon, authenticated`.
- Zero alterations made to `auth`, `storage`, `realtime`, `extensions`, `supabase_admin`, or `authenticator`.

---

## 4. Controlled Remote Prisma Migration Deployment (Verified in Stage B)

All **5 approved forward-only migrations** deployed cleanly to `pnipvspmywinnbnwzhkf` via `erp_migrator` (`DIRECT_DATABASE_URL`, `sslmode=verify-full`, `sslrootcert=.certs/prod-ca-2021.crt`) with zero migration rewrites and zero privilege expansion:

1. `20261128073000_phase02_init_schemas_and_platform` — Applied (`finished = true`)
2. `20261128073100_phase02_rls_helpers_and_grants` — Applied (`finished = true`)
3. `20261128090000_phase03_identity_org_rbac_audit` — Applied (`finished = true`)
4. `20261128090100_phase03_identity_rls_helpers_and_grants` — Applied (`finished = true`)
5. `20261128110000_phase03a_iam_security_hardening` — Applied (`finished = true`)

**Post-Deployment Catalog Audit Verified:**

- `prisma migrate status` -> `Database schema is up to date!` (`EXIT_CODE=0`); `prisma migrate diff` -> `No difference detected.` (`EXIT_CODE=0`).
- **12/12 logical schemas** created and owned by `erp_migrator`.
- **15/15 application tables** created and owned by `erp_migrator`: **14/15** with `ENABLE + FORCE RLS` (including `platform.external_identities` and `audit.security_events`); only global read-only `platform.permissions` omits tenant RLS intentionally.
- **Seeded RBAC catalogs:** `44` permissions, `15` system role templates, `119` role-permission mappings.
- **Zero privilege leakage:** `PUBLIC`, `anon`, and `authenticated` hold `0` schema/table/function privileges across all 12 ERP schemas and `public._prisma_migrations`.
- **All 5 `SECURITY DEFINER` functions** owned by non-superuser `erp_migrator` (`rolsuper=false`, `rolbypassrls=false`), locked `search_path`, `public/anon/authenticated EXECUTE = false`, and `bootstrap_*` functions unreachable by `erp_app_runtime`.
- **All 3 integrity/immutability triggers active (`tgenabled = 'O'`):** `trg_security_events_append_only`, `trg_roles_system_code_unique`, `trg_role_assignments_validate_integrity`.

**Strictly Prohibited on Hosted DB:** `prisma migrate reset`, `prisma db push`, `SHADOW_DATABASE_URL` pointing to Supabase, or unreviewed `DROP SCHEMA`.

---

## 5. Supabase Data API Lockdown & Auth Configuration (Verified in Stage B)

1. **Data API (`Project Settings -> Data API -> Exposed schemas`):** Confirmed strictly `public`, `graphql_public` only (`Automatically expose new tables` = OFF). Verified `HTTP 406` on direct PostgREST queries against `platform.tenants` and `audit.security_events` using both `SUPABASE_PUBLISHABLE_KEY` (`anon`) and a real authenticated hosted `ES256` user JWT.
2. **Asymmetric Signing Keys (`ES256`):** Confirmed active **`ECC (P-256)` (`ES256`)** signing key (`kid: 19b705b9-f788-4728-ba3c-9d0f81c2e8fb`) live at `https://pnipvspmywinnbnwzhkf.supabase.co/auth/v1/.well-known/jwks.json`. No keys rotated.
3. **Auth Hardening (Reload-Verified):** `Allow new users to sign up` = **OFF**, `Confirm email` = **ON**, `Minimum password length` = **`12`**, `Access token expiry` = **`900s`** (15m), `TOTP (App Authenticator)` = **Enabled**, `Enhanced MFA Security` = **ON**, `Site URL` = `http://localhost:3000`, explicit Redirect URLs = `http://localhost:3000/auth/callback` and `http://localhost:3000/invitations/accept`.

---

## 6. Secure Environment Isolation (Verified)

All hosted credentials remain strictly outside Git in ignored local files (`.env.*` and `.certs/` in `.gitignore`):

- **Local Development / Default Tests:** `127.0.0.1:15432` disposable Docker PostgreSQL (guarded by `assertLocalTestEnvironmentIsolated()`).
- **`.env.hosted-dev` (Runtime Only):** `SUPABASE_PROJECT_REF=pnipvspmywinnbnwzhkf`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_...`), `SUPABASE_AUTH_ISSUER`, `SUPABASE_AUTH_AUDIENCE=authenticated`, `DATABASE_URL` (`erp_app_runtime.pnipvspmywinnbnwzhkf`), `DATABASE_SSL_ROOT_CERT_PATH=.certs/prod-ca-2021.crt`, `DATABASE_POOL_MAX=5`.
- **`.env.hosted-dev.admin` (Migration / Admin Only):** `DIRECT_DATABASE_URL` (`erp_migrator.pnipvspmywinnbnwzhkf`), `DATABASE_SSL_ROOT_CERT_PATH`, `SUPABASE_SERVICE_ROLE_KEY` (`sb_secret_...`).
- **`.env.hosted-dev.testusers` (Synthetic Dev Test Creds Only):** Generated high-entropy passwords for the 4 synthetic `example.invalid` dev test users.

---

## 7. Retained Synthetic Dev Organisations & Test Accounts (`travel-accounting-erp-dev`)

Bootstrapped idempotently via `packages/database/src/seed/hosted-dev-bootstrap.ts` (`erp_migrator`):

- **Retained Synthetic Tenants/Orgs:**
  - `erp-dev-alpha` (`01937000-0000-7400-8001-000000000001`) -> `DEV-MY-01` (`DEV-KUL`, `DEV-PEN`), `DEV-SG-01` (`DEV-SIN`)
  - `erp-dev-beta` (`01937000-0000-7400-8002-000000000001`) -> `DEV-BETA-01` (`DEV-JHB`)
- **Retained Synthetic Auth Accounts (`example.invalid`, zero real emails, `0` residual TOTP factors):**
  > **Discrepancy Record (Originally Proposed 3 vs Retained 4 Synthetic Users):** Stage B originally proposed 3 synthetic identities (Admin, Branch/Auditor, and one Unmapped/Unconfirmed user). Because Supabase Auth (`Confirm email = ON`) enforces sign-in rejection on unconfirmed accounts (`400 email_not_confirmed`), testing BOTH Supabase Auth's unconfirmed-email rejection AND NestJS's `403 IDENTITY_NOT_PROVISIONED` rejection on a valid signed `ES256` JWT without disabling email confirmation or forging claims required splitting the third test identity into two separate non-routable `example.invalid` accounts (`dev.unconfirmed@example.invalid` and `dev.unmapped@example.invalid`). No hosted users are modified automatically without explicit approval.
  > **Ownership, Purpose & Retention Policy:** All 4 accounts are owned by Dev/QA Engineering exclusively for non-production verification in `travel-accounting-erp-dev` (`pnipvspmywinnbnwzhkf`), carry zero real PII, store credentials strictly in gitignored `.env.hosted-dev.testusers`, are verified to have all retained memberships restored to `active` (`DEV-MY-01`/`DEV-KUL` and `DEV-BETA-01`) with `0` residual TOTP factors, and MUST NEVER be copied to Staging or Production (delete or rotate credentials on environment teardown).
  1. `dev.alpha.admin@example.invalid` (`fce8a16a-6990-4c1e-9118-ae78c95c2424`, admin-confirmed) — Owner: Dev/QA Engineering; Purpose: `erp-dev-alpha` `tenant_admin` (`tenant` scope) Auth/MFA/RBAC tests; Retention: Dev-only.
  2. `dev.alpha.auditor@example.invalid` (`1c718e6e-f6c5-4e6d-9e37-5bd8654d7093`, admin-confirmed) — Owner: Dev/QA Engineering; Purpose: Dual-tenant non-admin (`erp-dev-alpha` `DEV-MY-01`/`DEV-KUL` `external_auditor` at `branch` scope + `erp-dev-beta` `DEV-BETA-01` `management_viewer` at `company` scope) for scope, MFA-vs-RBAC & cross-tenant revocation tests; Retention: Dev-only (memberships verified `active`).
  3. `dev.unconfirmed@example.invalid` (`71cee23d-6a52-43ba-9112-dc65a7745bc1`, unconfirmed, unmapped) — Owner: Dev/QA Engineering; Purpose: Verify live `400 email_not_confirmed` & `EMAIL_NOT_VERIFIED` rejection; Retention: Dev-only (0 ERP rows).
  4. `dev.unmapped@example.invalid` (`459cbc96-6016-4010-a51e-eca4f322b468`, admin-confirmed, unmapped) — Owner: Dev/QA Engineering; Purpose: Verify live `403 IDENTITY_NOT_PROVISIONED` on valid `ES256` JWTs; Retention: Dev-only (0 ERP rows).
- **Smoke Suite:** `pnpm test:hosted-smoke` (`tests/hosted/phase03a-hosted-smoke.test.ts` via `vitest.hosted.config.mts`) — **2/2 passed** (`2.42s` post-cleanup) strictly via `erp_app_runtime` over TLSv1.3.
