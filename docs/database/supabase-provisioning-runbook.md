# Supabase Development Provisioning Runbook (`travel-accounting-erp-dev`)

> **Execution Status (Phase 02):** **PREPARED — NOT EXECUTED.** No remote Supabase project has been provisioned, connected to, or migrated. Execute this runbook ONLY after explicit project-owner authorisation.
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

## 3. Supabase Data API (PostgREST) Lockdown

1. Navigate to **Project Settings -> Data API -> Exposed schemas**:
   - Confirm **NONE** of the 12 ERP schemas (`platform`, `config`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting`) are exposed.
   - Ideally disable unused PostgREST exposure or keep only empty `public` with zero ERP tables.
2. Confirm `anon` and `authenticated` roles hold zero privileges across all 12 ERP schemas (automatically reinforced by Migration `20261128073100_phase02_rls_helpers_and_grants`).

---

## 4. Connection Architecture, IPv4/IPv6 & Connection Budgeting

| Consumer                                   | Env Variable          | Supabase Endpoint                                                         | Port   | Role                            | IPv4 / IPv6                              | Notes                                                                                                                     |
| ------------------------------------------ | --------------------- | ------------------------------------------------------------------------- | ------ | ------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **NestJS API & Worker Runtime**            | `DATABASE_URL`        | Supavisor Transaction Pooler (`aws-0-ap-southeast-1.pooler.supabase.com`) | `6543` | `erp_app_runtime.<project-ref>` | IPv4 & IPv6                              | Append `?pgbouncer=true&sslmode=verify-full`; uses `@prisma/adapter-pg` + `pg.Pool`; enforces `SET LOCAL` per transaction |
| **Prisma Migrate CLI (IPv6-capable host)** | `DIRECT_DATABASE_URL` | Direct Connection (`db.<project-ref>.supabase.co`)                        | `5432` | `erp_migrator`                  | IPv6 default (IPv4 paid add-on optional) | Append `?sslmode=verify-full`; NEVER port `6543`                                                                          |
| **Prisma Migrate CLI (IPv4-only CI/dev)**  | `DIRECT_DATABASE_URL` | Supavisor Session Pooler (`aws-0-ap-southeast-1.pooler.supabase.com`)     | `5432` | `erp_migrator.<project-ref>`    | IPv4 & IPv6                              | Supports advisory locks & prepared statements required by Prisma Migrate                                                  |

### Connection Budget Planning (Example: Small/Medium Production Tier — ~60–100 Max PG Direct / 200+ Pooled)

| Workload                                        | Recommended `DATABASE_POOL_MAX` per Replica | Timeout Policy                                |
| ----------------------------------------------- | ------------------------------------------- | --------------------------------------------- |
| API Replica (`apps/api`, 2 replicas)            | `10` each (`20` total)                      | Connect `5s`, Statement `15s`, Query `20s`    |
| Background Worker (`apps/worker`, 1–2 replicas) | `5` each (`5–10` total)                     | Connect `10s`, Statement `120s`, Query `130s` |
| Controlled Migrations / Admin / Backup          | `1–2` transient sessions on `:5432`         | Direct / Session Pooler only                  |
| Headroom for Supabase system/Auth/Storage       | Keep >= 35% pool headroom                   | Monitor via Supabase DB telemetry             |

---

## 5. Secrets Management & First Authorised Migration Verification

1. Store `DATABASE_URL`, `DIRECT_DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_AUTH_ISSUER`, and server-only `SUPABASE_SERVICE_ROLE_KEY` in the deployment secret manager (Railway/GitHub Actions Secrets) — never in Git or frontend bundles.
2. Keep `SHADOW_DATABASE_URL` pointing strictly to a **local** Docker PostgreSQL database (never set it to Supabase!).
3. Once explicitly authorised to migrate `travel-accounting-erp-dev`:
   ```powershell
   # Verify migration status & apply controlled migrations strictly as non-superuser erp_migrator
   pnpm prisma:migrate:status
   pnpm prisma:migrate:deploy
   ```
4. Verify live readiness via `GET /api/v1/health/ready` (`database.status === "up"`, `supabaseAuth.status === "configured"`) and verify `erp_app_runtime` cannot access `public._prisma_migrations` or bypass RLS.
