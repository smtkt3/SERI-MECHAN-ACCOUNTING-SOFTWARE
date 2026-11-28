# Controlled Database Seeding Strategy

> **Golden Rule:** Never mix synthetic development data, automated test fixtures, reference tables, and production initialisation scripts. Never seed real customer, airline, payroll, or Seri Mechan Travel financial records, and NEVER auto-seed production during deployment.

---

## 1. Four-Category Seeding Taxonomy

| Category                         | Ownership & Trigger                                                                  | Permitted Contents                                                                                                                     | Environment Restrictions                                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **1. Reference Data**            | Versioned Prisma migrations or reviewed idempotent reference loaders (Phase 04+)     | Stable ISO catalogues (e.g., ISO-4217 currency definitions & minor units) — **never** unapproved Malaysian statutory tax/payroll rates | All environments (strictly controlled & versioned)                                                                            |
| **2. Development Seed Data**     | Explicit developer CLI `pnpm db:seed:dev` (`packages/database/src/seed/dev-seed.ts`) | Strictly synthetic multi-tenant, multi-company, multi-branch demo records (`Alpha Travel Group`, `Beta Voyages Holdings`)              | **Hard-blocked** in `staging` & `production` AND **hard-blocked** against any non-local host via `assertSafeLocalDatabaseUrl` |
| **3. Automated Test Fixtures**   | Isolated Testcontainers / Vitest test files (`tests/integration/*.test.ts`)          | Ephemeral synthetic UUIDs created inside disposable tmpfs PostgreSQL containers and destroyed in `afterAll`                            | Local/CI `test` environment ONLY                                                                                              |
| **4. Production Initialisation** | Explicit, audited onboarding runbook (Phases 03–04+)                                 | Authorised tenant/company creation, verified IAM admin binding, and accountant-approved COA/fiscal calendar                            | Explicit human authorisation ONLY — **never** automated on container boot                                                     |

---

## 2. Phase 02 Local Development Seed (`pnpm db:seed:dev`)

Implemented in [dev-seed.ts](../../packages/database/src/seed/dev-seed.ts):

- **Execution Security:** Connects strictly as restricted **`erp_app_runtime`** (`DATABASE_URL`) and runs inside `executeUnifiedPrismaTenantTransaction` per tenant — exercising real RLS rather than bypassing it.
- **Safety Guard:** `assertSafeLocalDatabaseUrl(connectionString, environment, 'db:seed:dev')` aborts immediately if `NODE_ENV` is `staging` or `production`, or if `DATABASE_URL` points to any non-local hostname (e.g., `*.supabase.co` / `*.pooler.supabase.com`).
- **Synthetic Multi-Tenant Topology Seeded (Idempotent `upsert`):**
  - **Synthetic Tenant A (`alpha-travel-demo`):**
    - Company A1 (`ALPHA-MY-HQ`, `MYR`, `Asia/Kuala_Lumpur`) -> Branches `KUL-HQ`, `PEN-01`
    - Company A2 (`ALPHA-SG-SUB`, `SGD`, `Asia/Singapore`) -> Branches `SIN-HQ`, `SIN-AIRPORT`
  - **Synthetic Tenant B (`beta-voyages-demo`):**
    - Company B1 (`BETA-MY-HQ`, `MYR`, `Asia/Kuala_Lumpur`) -> Branch `JHB-MAIN`
- **Deferred Intentionally:** No Chart of Accounts (Phase 04), no IAM users/roles (Phase 03), and no Seri Mechan Travel production tenant/company records are seeded in Phase 02.
