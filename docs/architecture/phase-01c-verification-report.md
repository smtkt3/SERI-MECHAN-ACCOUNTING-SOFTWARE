# Phase 01C — Final Infrastructure Verification & Foundation Approval Report

> **Project:** Enterprise Travel Accounting ERP (Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation)
> **Date:** 28 November 2026
> **Objective:** Execute live Docker, PostgreSQL 17, Row Level Security (RLS), Prisma 7 + Native SQL unified transaction, production Linux Alpine Docker image, and local Redis 7 infrastructure verifications to close the final three outstanding HIGH findings (`HIGH-01`, `HIGH-02`, `HIGH-07`) before Phase 02.
> **Final Verdict:** **`PASS — Ready for Phase 02`**

---

## 1. Docker Environment Verification

| Command                       | Exit Code | Observed Result                                                                                                                 |
| ----------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `docker --version`            | `0`       | `Docker version 29.9.3, build 5457199`                                                                                          |
| `docker compose version`      | `0`       | `Docker Compose version v5.7.1`                                                                                                 |
| `docker info --format ...`    | `0`       | `ServerVersion=29.9.3`, `OSType=linux`, `Architecture=x86_64`, `CPUs=12`, `MemBytes=6090928128` (~5.67 GiB), `Driver=overlayfs` |
| `Get-PSDrive C`               | `0`       | `185.9 GB` free (`289.94 GB` used)                                                                                              |
| `docker run --rm hello-world` | `0`       | Pulled `hello-world` (`amd64`), executed cleanly (`Hello from Docker!`)                                                         |

**Host Defect Caught & Remediated:** Windows Hyper-V / WinNAT reserves TCP ports `5398–5497` (`netsh interface ipv4 show excludedportrange protocol=tcp`), colliding with hardcoded port `5433` in `docker-compose.test.yml`. Both `docker-compose.yml` and `docker-compose.test.yml` were hardened to bind strictly to `127.0.0.1` (preventing LAN exposure) with configurable port overrides (`127.0.0.1:${ERP_TEST_PG_PORT:-15433}:5432`, `127.0.0.1:${ERP_LOCAL_PG_PORT:-5432}:5432`, `127.0.0.1:${ERP_LOCAL_REDIS_PORT:-6379}:6379`).

---

## 2. PostgreSQL Startup, Initialisation SQL, Roles & Privileges (`HIGH-01`)

- **Command:** `docker compose -f docker-compose.test.yml up -d --wait` -> `postgres:17-alpine` (`erp-test-postgres`, `tmpfs` storage) started and passed healthcheck (`pg_isready -U erp_migrator -d travel_erp_test`, status `Healthy`, exit `0`).
- **Bootstrap Execution:** Container init executed `/docker-entrypoint-initdb.d/01-init-roles.sql` (`DO`). Explicit idempotency re-run with strict error stop:
  `docker exec -i erp-test-postgres psql -U erp_migrator -d travel_erp_test -v ON_ERROR_STOP=1 -f /docker-entrypoint-initdb.d/01-init-roles.sql` -> `DO` (exit `0`).
- **Role Verification (`pg_roles`):**
  - `erp_app_runtime`: `rolcanlogin=t`, `rolsuper=f`, `rolcreatedb=f`, `rolcreaterole=f`, `rolinherit=f`, **`rolbypassrls=f`**.
  - `erp_migrator`: `rolcanlogin=t` (note: in local Docker Compose, `POSTGRES_USER` creates the bootstrap owner; on Supabase staging/production, `erp_migrator` will be provisioned as a dedicated non-superuser schema owner in Phase 02).
- **Privilege Matrix Verification:**
  - `runtime_db_connect = t`, `runtime_db_temp = t`, **`runtime_db_create = f`**, **`runtime_public_create = f`**.
  - **`public_db_connect = f`**, **`public_db_temp = f`**, **`public_db_create = f`**, **`public_schema_create = f`** (all unnecessary `PUBLIC` grants revoked).
- **Negative Privilege Probes (`psql -U erp_app_runtime`):**
  - `SELECT current_user, session_user;` -> `erp_app_runtime` (exit `0`).
  - `CREATE SCHEMA unauthorized_schema;` -> `ERROR: permission denied for database travel_erp_test` (exit `1`).
  - `CREATE TABLE public.unauthorized_table (id int);` -> `ERROR: permission denied for schema public` (exit `1`).
- **Schema Lifecycle & Zero Premature Tables:** Only `public` (`pg_database_owner`) exists with `0` user tables. Prisma Migrate remains sole owner of creating the 12 approved logical schemas (`platform`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting`, `config`) in Phase 02.
- **`HIGH-01` Final Status:** **`RESOLVED AND VERIFIED`**

---

## 3. Real PostgreSQL Integration, Tenant RLS Isolation & Unified Prisma+SQL Transactions (`HIGH-07`)

- **Prisma 7 Runtime Enhancement:** Wired `prisma generate --config ./prisma.config.ts` into `@erp/database` `build` and `typecheck` scripts and exported `createPrismaClient(pool)` + `PrismaClient` + `Prisma` from `packages/database/src/prisma-transaction-contract.ts` (backed by `@prisma/adapter-pg`, zero committed generated files).
- **Command:** `pnpm test:integration` (`vitest run --config vitest.integration.config.mts`) executing against a real disposable Testcontainers `postgres:17-alpine` container using the restricted `erp_app_runtime` (`NOBYPASSRLS`) role and a temporary test-only fixture schema (`_phase01c_rls_fixture`, dropped in `afterAll`).
- **Result:** **`9 executed, 9 passed, 0 failed, 0 skipped`** (`tests/integration/postgres-foundation.integration.test.ts`):
  1. `SELECT 1` readiness verified `up` under restricted `erp_app_runtime`.
  2. Role attributes (`NOSUPERUSER`, `NOBYPASSRLS`), `PUBLIC` revocations, and unauthorized DDL denial verified.
  3. Real transaction `COMMIT`, exception `ROLLBACK`, and client release verified across 8 sequential transactions on `maxConnections: 1`.
  4. Transaction-scoped `SET LOCAL` (`app.current_tenant_id`, `app.current_company_id`, `app.current_actor_id`) verified inside transaction and confirmed empty (`''`) on the exact reused `pg_backend_pid()` after both commit and rollback.
  5. Concurrent Tenant A & Tenant B transactions verified isolated in parallel across distinct backend PIDs (`pg_sleep(0.05)`).
  6. Strict RLS tenant isolation under `erp_app_runtime` (`FORCE ROW LEVEL SECURITY` on temporary fixture): Tenant A blocked from inserting Tenant B rows (`row-level security policy`), cannot `SELECT` Tenant B rows, `UPDATE` affects `0` rows, `DELETE` affects `0` rows, missing tenant context returns `0` rows on reused connection, and Tenant B's record remains intact.
  7. Unified Prisma 7 (`@prisma/adapter-pg`) + parameterised native SQL verified via `executeUnifiedPrismaTenantTransaction`: both `tx.$queryRaw` and `tx.$executeRawUnsafe` share the exact same `pg_backend_pid()`, exact same `pg_current_xact_id()`, and active `SET LOCAL` RLS tenant context, with zero post-commit leakage.
  8. Unified Prisma 7 + native SQL atomic rollback verified rolling back both operations cleanly on failure with zero context leakage.
  9. Unreachable PostgreSQL connection failure handled cleanly (`status: 'down'`, sanitized detail omitting host/port).
- **Scope Honesty Note:** These tests verify the database foundation, connection/transaction primitives, and a temporary test-only RLS fixture; every Phase 02+ business table will require its own RLS policy and real-PostgreSQL isolation tests.
- **`HIGH-07` Final Status:** **`RESOLVED AND VERIFIED`**

---

## 4. Production Linux Docker Image Builds & Composition (`HIGH-02`)

- **Build Hygiene Fix:** Added root `.dockerignore` excluding `.git`, `node_modules`, `dist`, `.turbo`, `docs`, `tests`, `.env*` (except `.env.example`), and `*.pem`/`*.key` (build context reduced to `451.29 kB`).
- **Commands & Results:**
  - `docker build -f infrastructure/docker/api.Dockerfile -t travel-erp-api:phase01c .` -> exit `0` (`484 MB`).
  - `docker build -f infrastructure/docker/worker.Dockerfile -t travel-erp-worker:phase01c .` -> exit `0` (`314 MB`).
- **Verified Inside Linux/x64 Alpine Runtime Containers (`node:24.18.0-alpine`):**

| Check                                                                                                          | `travel-erp-api:phase01c`      | `travel-erp-worker:phase01c`      |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------ | --------------------------------- |
| Non-root user / UID / GID                                                                                      | `erp` (`uid=100`, `gid=101`)   | `erp` (`uid=100`, `gid=101`)      |
| Platform / Node.js                                                                                             | `linux/x64` / `v24.18.0`       | `linux/x64` / `v24.18.0`          |
| `/app/dist/main.js` present                                                                                    | `true`                         | `true`                            |
| `.pnpm` prod store entries                                                                                     | `208`                          | `112`                             |
| Forbidden dev/opt deps (`testcontainers`, `vitest`, `eslint`, `typescript`, `prettier`, `pino-pretty`, `tsx`)  | `0` each                       | `0` each                          |
| Non-`.d.ts` `.ts` source files                                                                                 | `0`                            | `0`                               |
| `.env*` / `.pem` / `.key` files                                                                                | `0`                            | `0`                               |
| Prisma 7 generated runtime client (`client.js`, `createPrismaClient`, `PrismaClient`, `createPrismaPgAdapter`) | Verified loadable inside Linux | N/A (not used in Phase 01 worker) |

- **`HIGH-02` Final Status:** **`RESOLVED AND VERIFIED`**

---

## 5. Container Runtime & Local Redis 7 Foundation Verification

### API Container (`travel-erp-api:phase01c`, `NODE_ENV=production`)

- **Live PG 17 (`erp_app_runtime`) + Live Redis 7 (`erp-local-redis`):**
  - `GET /api/v1/health/live` -> `HTTP 200` (`httpAdapter: "fastify"`, strict CSP with zero `'unsafe-inline'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`).
  - `GET /api/v1/health/ready` -> `HTTP 200`, `status: "ready"`, `database: "up"` (`91.69ms`), `redis: "up"` (`27.85ms`, `PONG`), `supabaseAuth: "configured"`, `supabaseStorage: "configured"`, `telemetry: "disabled"`.
  - `GET /api/docs` & `GET /api/docs-json` -> `HTTP 404` (Swagger disabled by default in production).
- **Redis Stopped / Timeout & Sanitization:** `GET /api/v1/health/ready` -> `HTTP 200` (since Redis is `required: false`), `redis.status: "down"` (`2005ms` bounded timeout), sanitized detail `"Redis connectivity check failed."`.
- **Database Unreachable:** `GET /api/v1/health/ready` -> `HTTP 503`, `status: "not_ready"`, `database.status: "down"`, sanitized detail `"PostgreSQL connectivity check failed."` (zero host/port leak).
- **Graceful Shutdown:** `docker stop -t 10` -> exit code `0`.

### Worker Container (`travel-erp-worker:phase01c`) & Local Redis 7

- **Local Redis (`docker compose --profile redis up -d --wait redis`):** `redis:7-alpine` healthy, `redis-cli ping` -> `PONG` (exit `0`).
- **`--smoke` mode:** Logged 7 registered queues, shut down cleanly, exit code `0`.
- **`standby` mode:** Stable after 5s (`Status=running`, `RestartCount=0`), `HTTP 200` on `/health/live` (including `eventLoopLagMs`) & `/health/ready` (`ready: true, status: "standby"`), graceful `SIGTERM` exit code `0`.
- **`active` mode (no `REDIS_URL`):** Failed fast with explicit configuration error, exit code `1`.
- **`active` mode (unreachable Redis):** Failed fast cleanly, exit code `1`.
- **`active` mode (live local Redis):** Stable (`Status=running`, `RestartCount=0`), `HTTP 200` on `/health/ready` (`mode: "active", status: "ready", redisConfigured: true, redisVerified: true, ready: true`), graceful `SIGTERM` disconnect & exit code `0`.
- **Planned Functionality Note:** Active BullMQ business job consumers and financial queue processors are **Planned** for Phase 05+; Phase 01C verifies the Redis probe/active startup connectivity, fast-fail probe vs BullMQ `maxRetriesPerRequest: null` option separation, and graceful shutdown foundation only.

---

## 6. Final Regression & Security Verification

All final post-edit regression commands executed cleanly with exit code `0`:

- `pnpm install --frozen-lockfile` — `0` (lockfile reproducible)
- `pnpm prisma:validate` — `0` (12 logical schemas valid under Prisma `7.10.1`)
- `pnpm build` — `0` (6/6 workspace packages incl. Prisma 7 client generation)
- `pnpm typecheck` & `pnpm typecheck:root` — `0` (strict TS `6.0.3` across all workspaces & root tests)
- `pnpm lint` — `0` (ESLint 10 strict type-checked: 0 errors, 0 warnings)
- `pnpm format:check` — `0` (100% Prettier compliant)
- `pnpm test` — `0` (**54 passed, 0 failed**, 0 Vitest CJS warnings)
- `pnpm test:integration` — `0` (**9 passed, 0 failed, 0 skipped** against real Testcontainers PostgreSQL 17)
- `pnpm audit --prod` — `0` (**0 vulnerabilities**)
- `pnpm audit --audit-level=high` — `0` (**0 high/critical vulnerabilities**; 2 moderate dev-only advisories strictly under `testcontainers > archiver`, confirmed absent from production Docker images)
- Secret & `.env` scan — `0` `.env` files, `0` secret hits
- Antigravity rule cap (`< 24,000` bytes) — `AGENTS.md` (17,089 B) and `.agents/rules/*.md` (2,405–3,648 B) all compliant

---

## 7. Final Foundation Approval Verdict

**Verdict:** **`PASS — Ready for Phase 02`**

All 21 Phase 01A findings (`7 HIGH`, `9 MEDIUM`, `5 LOW`), including `HIGH-01`, `HIGH-02`, and `HIGH-07`, are now **`RESOLVED AND VERIFIED`** through actual execution. Phase 02 (Supabase PostgreSQL Database Architecture) may begin once explicitly authorised by the project owner.
