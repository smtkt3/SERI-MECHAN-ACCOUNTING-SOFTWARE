# Phase 01B — Enterprise Architecture Remediation Tracking Report

> **Project:** Enterprise Travel Accounting ERP (Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation)
> **Scope:** Independent remediation and verification of all 21 findings from Phase 01A (`0 Critical`, `7 High`, `9 Medium`, `5 Low`), adoption of the 12 approved logical PostgreSQL schemas, roadmap alignment, and final Phase 01B quality gate.
> **Date:** 28 November 2026 (Updated in Phase 01C with real Docker, PostgreSQL 17, RLS, Prisma 7, and Redis infrastructure verification evidence)
> **Phase 01B Gate Verdict (Pre-Docker):** **CONDITIONAL PASS** (18/21 verified; `HIGH-01`/`HIGH-02` unverified and `HIGH-07` blocked due to missing local Docker).
> **Phase 01C Final Gate Verdict (Post-Infrastructure Verification):** **`PASS — Ready for Phase 02`** — All **21 of 21** Phase 01A findings (including `HIGH-01`, `HIGH-02`, and `HIGH-07`) are now **`RESOLVED AND VERIFIED`** through actual execution against Linux Docker containers, live PostgreSQL 17, and local Redis 7. See [phase-01c-verification-report.md](./phase-01c-verification-report.md) for full execution logs.

---

## 1. Executive Remediation Summary (Updated Post-Phase 01C)

| Severity   | Total Findings | Resolved & Verified | Implemented but Unverified | Blocked | Deferred | Not Applicable |
| ---------- | -------------- | ------------------- | -------------------------- | ------- | -------- | -------------- |
| **HIGH**   | 7              | **7**               | 0                          | 0       | 0        | 0              |
| **MEDIUM** | 9              | **9**               | 0                          | 0       | 0        | 0              |
| **LOW**    | 5              | **5**               | 0                          | 0       | 0        | 0              |
| **TOTAL**  | **21**         | **21**              | **0**                      | **0**   | **0**    | **0**          |

---

## 2. Detailed Issue-by-Issue Remediation Register

### HIGH-01 — PostgreSQL Bootstrap SQL Syntax Error & Unsafe Blanket Privileges

- **Original Issue ID:** `HIGH-01`
- **Verified Root Cause:** `infrastructure/docker/postgres/init-roles.sql` executed `GRANT CONNECT ON DATABASE current_database() TO erp_app_runtime;` (invalid PostgreSQL syntax because `GRANT ... ON DATABASE` requires a static database identifier, not a function call) and granted blanket `INSERT, UPDATE, DELETE` across default tables rather than enforcing least-privilege per-schema controls (e.g., append-only `audit`, immutable posted `accounting` rows).
- **Affected Files:**
  - `infrastructure/docker/postgres/init-roles.sql`
  - `.github/workflows/ci.yml`
  - `docs/database/postgresql-and-supabase-standards.md`
- **Proposed Solution:** Rewrite `init-roles.sql` using a dynamic PL/pgSQL `DO $$` block executing `format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), 'erp_app_runtime')`, revoke `CREATE` on `public` from `PUBLIC`, remove unsafe blanket DML grants, avoid competing schema creation with Prisma Migrate, and add a CI `psql` execution verification step.
- **Implementation Changes:**
  - Replaced invalid static `GRANT CONNECT` with validated dynamic `EXECUTE format(...)` in `infrastructure/docker/postgres/init-roles.sql`.
  - Enforced `erp_app_runtime` (`LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`) and `erp_migrator` (`NOSUPERUSER`) separation, revoked `PUBLIC` creation rights, and delegated schema-scoped DML grants to Phase 02 Prisma migrations.
  - Added an automated `psql -v ON_ERROR_STOP=1 -f infrastructure/docker/postgres/init-roles.sql` verification step to `.github/workflows/ci.yml`.
- **Verification Tests:** Live `postgres:17-alpine` startup via `docker-compose.test.yml`, explicit `psql -v ON_ERROR_STOP=1 -f /docker-entrypoint-initdb.d/01-init-roles.sql` idempotency run, PostgreSQL `pg_roles`/`has_database_privilege`/`has_schema_privilege` catalog queries, and negative privilege probes as `erp_app_runtime` (plus automated assertion in `pnpm test:integration`).
- **Actual Results:** `init-roles.sql` executed cleanly on container init and on explicit `ON_ERROR_STOP=1` re-run (`DO`, exit `0`); `erp_app_runtime` verified `rolcanlogin=t, rolsuper=f, rolcreatedb=f, rolcreaterole=f, rolinherit=f, rolbypassrls=f`; `PUBLIC` DB/schema privileges all `false`; unauthorized `CREATE SCHEMA` and `CREATE TABLE public.*` denied (`permission denied`, exit `1`).
- **Remaining Risks:** In local Docker Compose, `POSTGRES_USER=erp_migrator` is the container bootstrap owner; on Supabase staging/production, `erp_migrator` must be provisioned as a dedicated non-superuser schema owner (Phase 02 runbook).
- **Final Issue Status:** **`RESOLVED AND VERIFIED`** (cleared in Phase 01C)

---

### HIGH-02 — Broken Production Dockerfiles & Bundling of `devDependencies`

- **Original Issue ID:** `HIGH-02`
- **Verified Root Cause:** Original `api.Dockerfile` and `worker.Dockerfile` failed to copy all sibling workspace manifests reliably and copied full workspace `node_modules` (including `devDependencies` such as `testcontainers`, `vitest`, `eslint`, `typescript`, and `pino-pretty`) and raw `.ts` sources into the runtime container.
- **Affected Files:**
  - `infrastructure/docker/api.Dockerfile`
  - `infrastructure/docker/worker.Dockerfile`
  - `apps/api/package.json`, `apps/worker/package.json`
  - `packages/config/package.json`, `packages/contracts/package.json`, `packages/database/package.json`, `packages/observability/package.json`
  - `.github/workflows/ci.yml`
  - `tests/architecture/dependency-boundaries.test.ts`
- **Proposed Solution:** Rebuild both Dockerfiles as 3-stage builds using `turbo@2.11.13 prune <app> --docker`, `pnpm install --frozen-lockfile`, compiled workspace build, and native `pnpm --filter <app> --prod --no-optional deploy /prod/<app>` into a minimal non-root `node:24.18.0-alpine` runtime stage with explicit `"files": ["dist", ...]` allowlists, `STOPSIGNAL SIGTERM`, and `HEALTHCHECK`.
- **Implementation Changes:**
  - Rewrote `api.Dockerfile` and `worker.Dockerfile` with 3-stage `turbo prune` + `pnpm deploy --prod --no-optional` architecture.
  - Added `"files": ["dist", ...]` to all 6 workspace `package.json` manifests (guarded by architecture test).
  - Added a `docker-build-verify` job to `.github/workflows/ci.yml`.
- **Verification Tests:**
  - Added root `.dockerignore` excluding `node_modules`, `.git`, `dist`, `.turbo`, `docs`, `tests`, `.env*`, and `*.pem`/`*.key`.
  - Executed real Linux `docker build -f infrastructure/docker/api.Dockerfile -t travel-erp-api:phase01c .` and `docker build -f infrastructure/docker/worker.Dockerfile -t travel-erp-worker:phase01c .`.
  - Inspected inside both Linux/x64 Alpine containers: user/UID, `/app` layout, `.pnpm` production store entries, forbidden dev/optional packages, `.ts`/secret files, and Prisma 7 runtime exports (`createPrismaClient`, `PrismaClient`, `createPrismaPgAdapter`).
  - Executed live container runtime tests for API (connected to live PG 17 + Redis 7, DB-down sanitized `503`, production Swagger `404`, strict CSP, graceful `SIGTERM` exit `0`) and Worker (`--smoke` exit `0`, `standby` stable + `/health/live` & `/health/ready` `200`, `active` fail-fast exit `1` without/unreachable Redis, `active` connected to live local Redis `200` + graceful `SIGTERM` exit `0`).
- **Actual Results:**
  - `travel-erp-api:phase01c`: Built cleanly (exit `0`, 484 MB, 451.29 kB build context), runs as non-root `erp` (UID `100`), 208 prod `.pnpm` entries, `0` forbidden dev/optional deps (`testcontainers`/`vitest`/`eslint`/`typescript`/`prettier`/`pino-pretty`/`tsx`), `0` `.ts` sources, `0` secret/env files, Prisma 7 generated client present & loadable inside Linux.
  - `travel-erp-worker:phase01c`: Built cleanly (exit `0`, 314 MB), runs as non-root `erp` (UID `100`), 112 prod `.pnpm` entries, `0` forbidden dev/optional deps, `0` `.ts` sources, `0` secret/env files.
- **Remaining Risks:** None for Phase 01C foundation; container security scanning (Trivy/SBOM) recommended before staging deployment.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`** (cleared in Phase 01C)

---

### HIGH-03 — PostgreSQL Pool Error Resilience & `withTenantTransaction` Failure Semantics

- **Original Issue ID:** `HIGH-03`
- **Verified Root Cause:** `createManagedPgPool` omitted a `pool.on('error')` handler (risking unhandled EventEmitter crashes when Supavisor terminates idle connections), and `withTenantTransaction` could mask original business errors if `ROLLBACK` failed, fail to destroy broken clients (`release(true)`), leave `BEGIN` failures mishandled, or hide uncertain `COMMIT` failures that must never be blindly retried.
- **Affected Files:**
  - `packages/database/src/connection.ts`
  - `packages/database/src/tenant-context.ts`
  - `apps/api/src/core/database/database-lifecycle.service.ts`
  - `packages/database/tests/database.test.ts`
- **Proposed Solution:** Always attach `pool.on('error', ...)` forwarding to structured logging; harden `withTenantTransaction` with pre-connect UUID validation, `UncertainTransactionCommitError` (`commitUncertain: true`), guarded nested `ROLLBACK` preserving the original error + `onRollbackError`, failed-`BEGIN` client destruction without `ROLLBACK`, and guaranteed single `client.release(destroyClient)`.
- **Implementation Changes:** Implemented hardened pool error handling in `connection.ts` + `DatabaseLifecycleService` and complete transaction error state machine in `tenant-context.ts`.
- **Verification Tests:** 7 dedicated unit tests in `packages/database/tests/database.test.ts` covering synthetic pool `'error'` emission, successful commit, business exception rollback, failed `BEGIN` (`release(true)`, no `ROLLBACK`), failed `COMMIT` (`UncertainTransactionCommitError` + `release(true)`), failed `ROLLBACK` (original error preserved + `onRollbackError` called + `release(true)`), and invalid UUID rejection prior to `pool.connect()`.
- **Actual Results:** All 11 tests in `packages/database/tests/database.test.ts` **PASSED** (0 failed).
- **Remaining Risks:** Live PostgreSQL `SET LOCAL` + RLS isolation verification on real PostgreSQL remains tracked under `HIGH-07`.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### HIGH-04 — Production Swagger Exposure Default & Global Helmet CSP `'unsafe-inline'`

- **Original Issue ID:** `HIGH-04`
- **Verified Root Cause:** `SWAGGER_ENABLED` defaulted to `true` even in staging/production, and `@fastify/helmet` relaxed global CSP (`'unsafe-inline'`) across the entire API whenever Swagger was enabled instead of isolating Swagger UI CSP solely to `/api/docs`.
- **Affected Files:**
  - `packages/config/src/env.schema.ts`
  - `apps/api/src/app.factory.ts`
  - `packages/config/tests/env.schema.test.ts`
  - `apps/api/tests/api-smoke.test.ts`
  - `docs/security/enterprise-security-and-audit-architecture.md`
- **Proposed Solution:** Default `SWAGGER_ENABLED` to `false` in `staging` and `production` (`true` only in `development`/`test`); enforce strict global Helmet CSP with zero `'unsafe-inline'`; attach an `onSend` hook scoping Swagger's inline CSP strictly to `/api/docs` and `/api/docs/*` when enabled.
- **Implementation Changes:** Implemented environment-aware `SWAGGER_ENABLED` transform in `env.schema.ts` and strict global Helmet + route-scoped Swagger CSP hook in `app.factory.ts`.
- **Verification Tests:** `@erp/config` defaults tests, `@erp/api` dev & production smoke tests, plus live compiled `apps/api/dist/main.js` production-mode HTTP verification.
- **Actual Results:** Production mode returns `404` on `/api/docs` and `/api/docs-json`, and emits strict CSP without `'unsafe-inline'` on `/api/v1/health/live`; dev/test mode restricts `'unsafe-inline'` strictly to `/api/docs` while keeping `/api/v1/health/live` and `/api/docs-json` free of `'unsafe-inline'`. All tests **PASSED**.
- **Remaining Risks:** None.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### HIGH-05 — Logical PostgreSQL Schema Alignment (12 Approved Schemas)

- **Original Issue ID:** `HIGH-05`
- **Verified Root Cause:** Schema definitions drifted between Prisma configuration (`schema.prisma` lacking declared logical schemas), `init-roles.sql`, ADRs, and governance documentation.
- **Affected Files:**
  - `packages/database/prisma/schema.prisma`
  - `packages/database/src/prisma-transaction-contract.ts`
  - `AGENTS.md`
  - `.agents/rules/01-architecture-and-stack.md`, `.agents/rules/04-database-migrations-and-testing.md`
  - `docs/database/postgresql-and-supabase-standards.md`
  - `docs/architecture/module-boundaries.md`
  - `docs/architecture/decisions/ADR-009-multi-tenant-database-strategy.md`
  - `tests/architecture/dependency-boundaries.test.ts`
- **Proposed Solution:** Standardise on all 12 approved logical PostgreSQL schemas within one physical database (`platform`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting`, `config`) using Prisma 7 GA `multiSchema` (`schemas = [...]` in `datasource db`), export `APPROVED_POSTGRES_SCHEMAS`, map all 31 modules, and enforce via architecture test + `prisma validate`.
- **Implementation Changes:** Updated `schema.prisma`, `APPROVED_POSTGRES_SCHEMAS`, all governance/DB/module docs, and architecture tests.
- **Verification Tests:** `pnpm prisma:validate` + AST architecture test asserting all 12 schemas exist in `schema.prisma`.
- **Actual Results:** `pnpm prisma:validate` returned `The schema at prisma\schema.prisma is valid 🚀` (exit 0); architecture test **PASSED**.
- **Remaining Risks:** Physical creation of all 12 schemas and per-schema least-privilege grants will be verified in Phase 02 migration execution.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### HIGH-06 — Worker Standby Lifecycle Exiting Immediately

- **Original Issue ID:** `HIGH-06`
- **Verified Root Cause:** `apps/worker/src/main.ts` initialized NestJS application context without any active handle in standby mode, causing the worker process to exit immediately (`0`) instead of staying alive as a proper container daemon (triggering restart loops in Docker/Railway), while lacking explicit `active` fail-fast or `--smoke` validation modes.
- **Affected Files:**
  - `packages/config/src/env.schema.ts`
  - `apps/worker/src/main.ts`
  - `apps/worker/src/worker-app.module.ts`
  - `apps/worker/src/worker-runtime.service.ts`
  - `apps/worker/tests/worker-foundation.test.ts`
- **Proposed Solution:** Introduce explicit `WORKER_MODE` (`standby | active | smoke`) and `WORKER_HEALTH_PORT`: `standby` runs a lightweight `node:http` health server (`/health/live`, `/health/ready`) keeping the daemon cleanly alive until `SIGINT`/`SIGTERM`; `active` fails fast if `REDIS_URL` is absent or unreachable; `smoke` (`--smoke`) runs startup verification and exits `0` cleanly.
- **Implementation Changes:** Implemented all 3 modes, idempotent `SIGINT`/`SIGTERM` shutdown, event-loop lag reporting on `/health/live`, and Redis fail-fast startup probe in `WorkerRuntimeService` and `main.ts`.
- **Verification Tests:** 4 tests in `apps/worker/tests/worker-foundation.test.ts` + live compiled `apps/worker/dist/main.js` verification across `--smoke`, `standby`, and `active` (no Redis).
- **Actual Results:**
  - `--smoke`: exited `0` cleanly.
  - `standby`: remained alive after 3s, served `HTTP 200` on `/health/live` (with `eventLoopLagMs`) and `/health/ready` (`ready: true, status: "standby"`), shut down cleanly.
  - `active` (no `REDIS_URL`): failed fast with explicit message and exit code `1`.
- **Remaining Risks:** Live BullMQ queue processing against real Redis activates in Phase 05+.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### HIGH-07 — Skipped Live PostgreSQL & RLS Integration Tests (Docker Unavailable)

- **Original Issue ID:** `HIGH-07`
- **Verified Root Cause:** Neither Docker (`docker` CLI / Docker Desktop) nor a local PostgreSQL instance is installed on this Windows workstation (`docker installed: False`), causing Testcontainers integration tests (`tests/integration/postgres-foundation.integration.test.ts`) to skip.
- **Affected Files:**
  - `tests/integration/postgres-foundation.integration.test.ts`
  - `.github/workflows/ci.yml`
  - `docker-compose.test.yml`
- **Proposed Solution:** Keep integration tests honest (never fake green), repair CI PostgreSQL service healthcheck (`pg_isready -U erp_migrator -d travel_erp_test`) and `init-roles.sql` verification step in `.github/workflows/ci.yml`, and require execution on a Docker-enabled workstation or GitHub Actions CI before Phase 02 sign-off.
- **Implementation Changes:** Fixed `.github/workflows/ci.yml` Postgres readiness probe and added `init-roles.sql` verification step; re-verified Docker absence honestly.
- **Verification Tests:** Expanded `tests/integration/postgres-foundation.integration.test.ts` to 9 real PostgreSQL 17 integration tests executed via Testcontainers (`pnpm test:integration`) as restricted `erp_app_runtime` (`NOBYPASSRLS`) and real Prisma 7 (`@prisma/adapter-pg`).
- **Actual Results:** **`9 passed (9), 0 failed, 0 skipped`** — verified `SELECT 1` readiness, `init-roles.sql` role & DDL denial, commit/rollback/release across `maxConnections: 1`, `SET LOCAL` cleanup on reused `pg_backend_pid()`, concurrent Tenant A/B isolation, RLS tenant isolation (READ/INSERT/UPDATE/DELETE/missing-context), unified Prisma 7 + native SQL shared transaction & atomic rollback, and unreachable DB sanitized failure handling.
- **Remaining Risks:** Phase 01C verifies the database foundation and a temporary test-only RLS fixture table; every future Phase 02+ business table will require its own explicit RLS policy and real-PostgreSQL isolation test suite.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`** (cleared in Phase 01C)

---

### MED-01 — Readiness Error Leakage & Honest `configured` vs `up` Semantics

- **Original Issue ID:** `MED-01`
- **Verified Root Cause:** `/api/v1/health/ready` exposed raw PostgreSQL/Redis error strings (including internal host/port) and `SupabaseAuthConfigService` / `SupabaseStorageConfigService` reported `'up'` from static environment strings without live verification.
- **Affected Files:**
  - `packages/contracts/src/health.ts`
  - `packages/database/src/health.ts`
  - `apps/api/src/core/database/database-lifecycle.service.ts`
  - `apps/api/src/core/redis/redis-lifecycle.service.ts`
  - `apps/api/src/core/auth/supabase-auth-config.service.ts`
  - `apps/api/src/core/storage/supabase-storage-config.service.ts`
- **Proposed Solution:** Add `'configured'` to `DependencyHealthStatus`, report `'configured'` (never `'up'`) for unprobed Auth/Storage settings, and sanitize DB/Redis probe failure details in `staging`/`production` while logging full redacted diagnostics internally.
- **Implementation Changes:** Implemented across contracts, database health probe, and all API lifecycle services.
- **Verification Tests:** `@erp/contracts`, `@erp/database`, `@erp/api` hardened production smoke tests, and live compiled production API probe.
- **Actual Results:** Production `/api/v1/health/ready` returns `503 not_ready`, `database.detail === "PostgreSQL connectivity check failed."` (zero host/port leakage), `supabaseAuth.status === "configured"`, `supabaseStorage.status === "configured"`. All tests **PASSED**.
- **Remaining Risks:** Live JWKS and private bucket reachability probes will activate in Phase 03.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### MED-02 — Database Timeouts, Non-Local TLS Enforcement & Migration URL Guardrails

- **Original Issue ID:** `MED-02`
- **Verified Root Cause:** `pg.Pool` lacked explicit `statement_timeout`/`query_timeout`, non-local `sslmode=no-verify` was only checked in staging/production, `DIRECT_DATABASE_URL` did not reject Supavisor port `6543`, and readiness probes lacked a hard timeout wrapper.
- **Affected Files:**
  - `packages/config/src/env.schema.ts`
  - `packages/database/src/connection.ts`
  - `packages/database/src/health.ts`
  - `apps/api/src/core/database/database-lifecycle.service.ts`
- **Proposed Solution:** Define `DATABASE_TIMEOUT_POLICIES` (`api`, `readiness`, `worker`, `reporting`), enforce TLS certificate verification for all non-local hosts across all environments, add `assertSafeMigrationConnectionUrl` blocking port `6543`, and bound `probeDatabaseReadiness` via `Promise.race` with `.unref()` timer and late-rejection protection.
- **Implementation Changes:** Implemented timeout config vars, connection inspection (`pgbouncerFlagPresent`, `DEFAULT_LOCAL_POSTGRES_HOSTS` incl. `::1`, `postgres-test`), TLS/port guards, and bounded probe timeout.
- **Verification Tests:** `@erp/config` and `@erp/database` unit tests covering non-local dev TLS rejection, `:6543` rejection, and hanging-query probe timeout.
- **Actual Results:** All tests **PASSED** with zero unhandled rejections.
- **Remaining Risks:** None.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### MED-03 — Unrestricted `trustProxy: true` & Health Liveness Rate-Limiting

- **Original Issue ID:** `MED-03`
- **Verified Root Cause:** `FastifyAdapter` hard-coded `trustProxy: true` (allowing spoofed `X-Forwarded-For` headers to bypass IP rate limits and falsify logs), and `@fastify/rate-limit` throttled `/api/v1/health/live` infrastructure probes.
- **Affected Files:**
  - `packages/config/src/env.schema.ts`
  - `apps/api/src/app.factory.ts`
  - `packages/config/tests/env.schema.test.ts`
  - `apps/api/tests/api-smoke.test.ts`
- **Proposed Solution:** Validate `TRUST_PROXY` (`false`, positive hop count `1..10` converted to Fastify `TrustProxyFunction`, `'loopback'`, or explicit proxy CIDR/IP list) while explicitly rejecting `true`; configure `@fastify/rate-limit` `allowList` to exempt `/api/v1/health/live` while still rate-limiting DB-probing routes like `/api/v1/health/ready`.
- **Implementation Changes:** Implemented `trustProxySchema`, `TrustProxyFunction` hop converter in `app.factory.ts`, and `allowList` exemption.
- **Verification Tests:** `@erp/config` `TRUST_PROXY` validation tests + `@erp/api` production smoke test sending 5 consecutive `/api/v1/health/live` requests (all `200`) and 4 `/api/v1/health/ready` requests (triggering `429`) under `RATE_LIMIT_MAX=2`.
- **Actual Results:** All tests **PASSED**.
- **Remaining Risks:** Multi-instance deployments (Phase 03+) will attach a Redis backing store to `@fastify/rate-limit`.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### MED-04 — Fragile Substring Architecture Tests Lacking AST & Layer Enforcement

- **Original Issue ID:** `MED-04`
- **Verified Root Cause:** `tests/architecture/dependency-boundaries.test.ts` used naive `source.includes(...)` checks on `domain/` only, which could produce false positives on comments/strings and failed to enforce `application/`, `infrastructure/`, `presentation/`, and cross-module encapsulation rules.
- **Affected Files:**
  - `tests/architecture/dependency-boundaries.test.ts`
- **Proposed Solution:** Parse real TypeScript ASTs via `typescript` (`ts.createSourceFile`) extracting `ImportDeclaration`, `ExportDeclaration`, dynamic `import()`, and `require()` specifiers to enforce all 4 DDD layers, cross-module encapsulation, DAG/cycles, Fastify-only, `"files"` allowlists, 12 Prisma schemas, and `< 24,000`-byte Antigravity rule caps.
- **Implementation Changes:** Completely upgraded `tests/architecture/dependency-boundaries.test.ts` to AST-based enforcement (7 comprehensive test cases).
- **Verification Tests:** `pnpm test:architecture`.
- **Actual Results:** **7 passed (7)** in 36ms.
- **Remaining Risks:** None.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### MED-05 — Split Correlation ID Generation & Incomplete Malaysian Statutory Log Redaction

- **Original Issue ID:** `MED-05`
- **Verified Root Cause:** `AppModule` configured `pinoHttp.genReqId` separately from `FastifyAdapter`, risking mismatched `req.id` vs `x-correlation-id`; Pino redaction omitted `req.body` and Malaysian statutory identifiers (TIN, EPF/KWSP, SOCSO/PERKESO, EIS, PCB, employee IDs) across nested payloads.
- **Affected Files:**
  - `apps/api/src/app.factory.ts`
  - `apps/api/src/app.module.ts`
  - `packages/observability/src/redaction.ts`
  - `packages/observability/tests/observability.test.ts`
  - `apps/api/tests/api-smoke.test.ts`
- **Proposed Solution:** Unify correlation ID generation exclusively inside `FastifyAdapter({ genReqId })`, remove dead `pinoHttp.genReqId`, and expand Pino redaction to cover `req.body` plus all Malaysian statutory/payroll/banking identifiers across 4 nesting levels.
- **Implementation Changes:** Unified `genReqId` in `app.factory.ts`, removed duplicate in `app.module.ts`, and expanded `LOG_REDACT_PATHS` in `redaction.ts`.
- **Verification Tests:** `@erp/observability` deep nested redaction test + `@erp/api` correlation tests + live compiled API log inspection.
- **Actual Results:** All nested statutory fields (`tin`, `epfNumber`, `socsoNumber`, `eisNumber`, `pcbNumber`, `req.body`) redacted cleanly; live API confirmed `req.id === correlationId === x-correlation-id`. All tests **PASSED**.
- **Remaining Risks:** None.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### MED-06 — Missing `UnitPriceStringSchema` & Negative Zero Accepted in Monetary Contracts

- **Original Issue ID:** `MED-06`
- **Verified Root Cause:** `@erp/contracts` lacked `UnitPriceStringSchema` (`NUMERIC(20,6)`) documented in ADR-010, and regex patterns for signed amounts/quantities permitted negative zero (`"-0"`, `"-0.0000"`).
- **Affected Files:**
  - `packages/contracts/src/money.ts`
  - `packages/contracts/tests/contracts.test.ts`
- **Proposed Solution:** Add `UnitPriceStringSchema` (`NUMERIC(20,6)`) and negative-zero lookahead `(?!-0(?:\.0+)?$)` on `MonetaryAmountStringSchema` and `QuantityStringSchema`, backed by boundary tests.
- **Implementation Changes:** Updated `money.ts` and expanded `contracts.test.ts`.
- **Verification Tests:** `packages/contracts/tests/contracts.test.ts` testing precision/scale boundaries, negative zero, scientific notation, leading zeros, and raw JS numbers.
- **Actual Results:** All 7 tests in `@erp/contracts` **PASSED**.
- **Remaining Risks:** None.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### MED-07 — Redis Fast-Fail Probe vs BullMQ `maxRetriesPerRequest: null` Policy

- **Original Issue ID:** `MED-07`
- **Verified Root Cause:** Redis client configuration did not explicitly separate fast-fail readiness/startup probe clients from blocking BullMQ worker clients (which officially require `maxRetriesPerRequest: null` per BullMQ documentation).
- **Affected Files:**
  - `apps/api/src/core/redis/redis-lifecycle.service.ts`
  - `apps/worker/src/queues/redis-connection-policy.ts`
  - `apps/worker/tests/worker-foundation.test.ts`
  - `docs/architecture/decisions/ADR-017-redis-and-bullmq.md`
- **Proposed Solution:** Enforce fast-fail options (`enableOfflineQueue: false`, `maxRetriesPerRequest: 1`, `commandTimeout`, `retryStrategy: () => null`) on probe clients and expose a dedicated `createBullMqWorkerRedisOptions` factory enforcing `maxRetriesPerRequest: null` for Phase 05+ BullMQ consumers.
- **Implementation Changes:** Implemented separated factories and updated ADR-017.
- **Verification Tests:** `@erp/worker` Redis connection policy unit test.
- **Actual Results:** **PASSED**.
- **Remaining Risks:** None.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### MED-08 — Dependency Hygiene, Root Typecheck & CI `pg_isready` Drift

- **Original Issue ID:** `MED-08`
- **Verified Root Cause:** Unused direct dependencies (`pg`, `@nestjs/testing` in `@erp/api`; `bullmq`, `@erp/database` in `@erp/worker`; `dotenv` as prod dep in `@erp/database`; `pino-pretty` as required prod dep in `@erp/observability`); root `tests/` were not typechecked in CI; CI PostgreSQL `pg_isready` used mismatched default role/database.
- **Affected Files:**
  - `apps/api/package.json`, `apps/worker/package.json`, `packages/database/package.json`, `packages/observability/package.json`
  - `package.json`, `pnpm-lock.yaml`, `.github/workflows/ci.yml`
- **Proposed Solution:** Prune unused dependencies, move `pino-pretty` to `optionalDependencies`, move `dotenv` to `devDependencies`, add `pnpm typecheck:root` and `pnpm audit --prod` to CI, fix `pg_isready -U erp_migrator -d travel_erp_test`, and re-sync `pnpm-lock.yaml`.
- **Implementation Changes:** Updated all 4 workspace manifests, root `package.json`, `.github/workflows/ci.yml`, and refreshed `pnpm-lock.yaml` (`-14` packages pruned).
- **Verification Tests:** `pnpm install --frozen-lockfile --offline`, `pnpm typecheck:root`, `pnpm audit --prod`, and pruned production bundle dependency checks.
- **Actual Results:** `pnpm audit --prod` returned **0 vulnerabilities**; `pnpm typecheck:root` exited `0`; pruned bundles confirmed `0` dev/optional dependencies.
- **Remaining Risks:** Two moderate dev-only advisories (`glob`, `minimatch`) remain upstream inside `testcontainers > archiver` (excluded from production bundles; tracked per ADR-024).
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### MED-09 — Unified Prisma + Native SQL Atomicity Contract & Missing Core Unit Tests

- **Original Issue ID:** `MED-09`
- **Verified Root Cause:** Architecture lacked a concrete helper proving how Prisma ORM and parameterised native SQL share a single PostgreSQL connection and `SET LOCAL` RLS boundary in Phase 02+, and `ZodValidationPipe` / `evaluateSystemReadiness` lacked direct unit test coverage.
- **Affected Files:**
  - `packages/database/src/prisma-transaction-contract.ts`
  - `packages/database/src/index.ts`
  - `packages/database/tests/database.test.ts`
  - `apps/api/tests/api-smoke.test.ts`
  - `AGENTS.md`, `docs/architecture/decisions/ADR-005-prisma-and-native-sql.md`, `docs/architecture/decisions/ADR-009-multi-tenant-database-strategy.md`
- **Proposed Solution:** Implement `createPrismaPgAdapter` and `executeUnifiedPrismaTenantTransaction` in `@erp/database`, document the single-interactive-transaction rule across governance/ADRs, and add direct unit tests for `executeUnifiedPrismaTenantTransaction`, `ZodValidationPipe`, and `evaluateSystemReadiness`.
- **Implementation Changes:** Implemented helper & adapter factory, updated docs, and added dedicated tests.
- **Verification Tests:** `@erp/database` unified Prisma transaction test + `@erp/api` `ZodValidationPipe` & `evaluateSystemReadiness` tests.
- **Actual Results:** All tests **PASSED**.
- **Remaining Risks:** Real Prisma Client interactive transaction integration test will activate alongside Phase 02 baseline models.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### LOW-01 — Vitest CommonJS Config Deprecation Warnings

- **Original Issue ID:** `LOW-01`
- **Verified Root Cause:** Vitest config files used `.ts` extension inside CommonJS-default workspace packages, emitting CJS Node API deprecation warnings.
- **Affected Files:** All 8 `vitest*.config.mts` files, root `package.json`, all 7 `tsconfig.json` files, `eslint.config.mjs`.
- **Proposed Solution:** Rename all 8 Vitest configs from `.ts` to `.mts` and include `**/*.mts` in TypeScript and ESLint configs.
- **Implementation Changes:** Renamed all 8 configs, updated references, and enabled typed linting for `.mts`.
- **Verification Tests:** `pnpm test`, `pnpm typecheck`, `pnpm typecheck:root`, `pnpm lint`.
- **Actual Results:** **0 Vitest CJS warnings**, 0 lint/type errors.
- **Remaining Risks:** None.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### LOW-02 — Event-Loop Lag Monitoring Foundation

- **Original Issue ID:** `LOW-02`
- **Verified Root Cause:** `@erp/observability` lacked a non-blocking Node.js event-loop delay monitoring hook.
- **Affected Files:** `packages/observability/src/event-loop-monitor.ts`, `packages/observability/src/index.ts`, `apps/worker/src/worker-runtime.service.ts`, `packages/observability/tests/observability.test.ts`.
- **Proposed Solution:** Implement `createEventLoopMonitor` wrapping `node:perf_hooks` `monitorEventLoopDelay`, wire into worker `/health/live`, and add unit tests.
- **Implementation Changes:** Implemented `EventLoopMonitorHandle` (`p50Ms`, `p95Ms`, `p99Ms`, `maxMs`) and wired into `WorkerRuntimeService`.
- **Verification Tests:** `@erp/observability` unit test + `@erp/worker` live `/health/live` payload verification.
- **Actual Results:** **PASSED** (live worker returned `eventLoopLagMs: { p50Ms, p95Ms, p99Ms, maxMs }`).
- **Remaining Risks:** None.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### LOW-03 — Explicit Fastify Timeouts & Single Environment Validation Pass

- **Original Issue ID:** `LOW-03`
- **Verified Root Cause:** Fastify adapter lacked explicit `connectionTimeout`, `requestTimeout`, and `keepAliveTimeout` configuration, and environment parsing ran twice during API bootstrap.
- **Affected Files:** `packages/config/src/env.schema.ts`, `apps/api/src/config/api-config.module.ts`, `apps/api/src/config/api-config.service.ts`, `apps/api/src/app.factory.ts`.
- **Proposed Solution:** Add bounded HTTP timeout env vars (`HTTP_CONNECTION_TIMEOUT_MS`, `HTTP_REQUEST_TIMEOUT_MS`, `HTTP_KEEP_ALIVE_TIMEOUT_MS`) and parse environment once in `createApiApplication`, passing `validatedEnv` directly into `FastifyAdapter` and `AppModule.register(validatedEnv)`.
- **Implementation Changes:** Implemented single-pass bootstrap and bounded Fastify timeouts.
- **Verification Tests:** `pnpm build`, `@erp/config` tests, `@erp/api` smoke tests.
- **Actual Results:** **PASSED**.
- **Remaining Risks:** None.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### LOW-04 — Itemised Blueprint V2 Traceability Appendix & Phased Roadmap Alignment

- **Original Issue ID:** `LOW-04`
- **Verified Root Cause:** `requirements-traceability-register.md` mapped only 26 grouped `REQ-*` rows without itemised W01–W40, P01–P64, and R001–R100 appendices, and phase numbers across docs needed alignment to the disciplined Section 15 roadmap and 4-gate accounting policy sign-off model.
- **Affected Files:**
  - `docs/requirements/requirements-traceability-register.md`
  - `docs/requirements/risks-assumptions-and-open-decisions.md`
  - `docs/architecture/module-boundaries.md`
  - `docs/architecture/phase-01-implementation-plan.md`
  - `AGENTS.md`, `README.md`
- **Proposed Solution:** Append complete itemised tables for all 40 workflows (`W01–W40`), 64 posting scenarios (`P01–P64`), and 100 reports (`R001–R100`) verbatim from Master Blueprint V2, align all phase references to Section 15 (Phases 01–13), and classify open policy decisions into Gates 1–4.
- **Implementation Changes:** Updated all 6 documentation files cleanly.
- **Verification Tests:** `pnpm format:check` + cross-document consistency review against Master Blueprint V2 PDF.
- **Actual Results:** All 204 itemised Blueprint V2 items (`40 + 64 + 100`) traced with page refs, owning modules, phases, dependencies, acceptance criteria, and required accounting validations; all marked honestly as `Planned`.
- **Remaining Risks:** Gate 1–4 accounting/tax sign-offs remain open business dependencies prior to their respective implementation phases.
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

### LOW-05 — Feature-Sliced Design (FSD) Adaptation to Next.js App Router

- **Original Issue ID:** `LOW-05`
- **Verified Root Cause:** Frontend governance referenced generic Feature-Sliced Design without explicitly resolving FSD's `pages/` layer conflict with Next.js App Router (`app/`).
- **Affected Files:**
  - `AGENTS.md`
  - `.agents/rules/01-architecture-and-stack.md`
  - `docs/design-system/enterprise-frontend-design-system.md`
  - `README.md`
- **Proposed Solution:** Document Next.js App Router FSD adaptation using strictly `app/`, `widgets/`, `features/`, `entities/`, and `shared/` (prohibiting legacy Next.js Pages Router `pages/` conventions).
- **Implementation Changes:** Updated all 4 architecture/design governance files.
- **Verification Tests:** Documentation review + Antigravity `< 24,000`-byte rule size check.
- **Actual Results:** **PASSED** (`AGENTS.md` = 17,089 bytes; all `.agents/rules/*.md` <= 3,648 bytes).
- **Remaining Risks:** None (actual frontend implementation begins in Phase 07).
- **Final Issue Status:** **`RESOLVED AND VERIFIED`**

---

## 3. Verification Execution Log (28 November 2026)

| Check / Command                                                                       | Exit Code | Verified Result                                                                                                                                                             |
| ------------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install` + `pnpm install --frozen-lockfile --offline`                           | `0`       | Pruned `-14` unused packages; lockfile reproducible offline in 104ms                                                                                                        |
| `pnpm prisma:validate`                                                                | `0`       | Prisma `7.10.1` validated 12 logical schemas (`schema.prisma is valid`)                                                                                                     |
| `pnpm build`                                                                          | `0`       | 6/6 workspace packages compiled cleanly under TypeScript `6.0.3` strict                                                                                                     |
| `pnpm typecheck`                                                                      | `0`       | 10/10 Turbo tasks passed                                                                                                                                                    |
| `pnpm typecheck:root`                                                                 | `0`       | Root `tests/` and root configs passed strict `tsc --noEmit`                                                                                                                 |
| `pnpm lint`                                                                           | `0`       | ESLint 10 strict type-checked: 0 errors, 0 warnings (incl. `.mts`)                                                                                                          |
| `pnpm format:check`                                                                   | `0`       | Prettier verified 100% compliant across repository                                                                                                                          |
| `pnpm test` (`test:unit` + `test:architecture`)                                       | `0`       | **54 passed, 0 failed**, **0 Vitest CJS warnings** (`9+7+5+11+4+11+7`)                                                                                                      |
| `pnpm test:integration`                                                               | `0`       | **2 skipped** (Docker not installed locally -> `HIGH-07 BLOCKED`)                                                                                                           |
| Local `turbo prune` + `pnpm --prod --no-optional deploy` (`@erp/api` & `@erp/worker`) | `0`       | API: 206 prod entries; Worker: 110 prod entries; `0` `.ts` sources; `0` devDeps; live boot succeeded                                                                        |
| Live compiled API (production defaults)                                               | `0`       | `/health/live` 200 (strict CSP, unified `req.id===correlationId`); `/health/ready` 503 (sanitized DB error, `supabaseAuth: configured`); `/api/docs` & `/api/docs-json` 404 |
| Live compiled Worker (`--smoke`, `standby`, `active`)                                 | `0` / `1` | `--smoke` exit `0`; `standby` stays alive & serves 200 `/health/live` + `/health/ready`; `active` without Redis exits `1`                                                   |
| `pnpm audit --prod`                                                                   | `0`       | **0 vulnerabilities**                                                                                                                                                       |
| `pnpm audit --audit-level=high`                                                       | `0`       | **0 high/critical vulnerabilities** (2 moderate dev-only in `testcontainers`)                                                                                               |
| Secret & `.env` scan (157 workspace files)                                            | `0`       | **0 `.env` files**, **0 secret pattern hits**                                                                                                                               |
| Antigravity rule cap check (`< 24,000` bytes)                                         | `0`       | `AGENTS.md` = 17,089 B; `.agents/rules/*.md` = 2,405–3,648 B                                                                                                                |
| `docker` availability check                                                           | N/A       | **`False` (NOT INSTALLED)** — blocks `HIGH-07` and live container execution of `HIGH-01`/`HIGH-02`                                                                          |
