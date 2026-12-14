# Enterprise Travel Accounting ERP

Production-grade **Enterprise Travel Accounting ERP** architected for Malaysian travel agencies — initially for **Seri Mechan Travel Sdn. Bhd.** — with a multi-tenant, multi-company, multi-branch SaaS foundation.

> **Current Stage:** **Phase 01B — Enterprise Architecture Remediation & Final Foundation Verification**
> Database tables, Supabase Auth execution, COA, central double-entry accounting engine, travel/IATA/payroll/tax business modules, and Next.js frontend screens belong to Phases 02–13.

---

## Architecture Highlights

- **Backend Core:** NestJS `12.6.3` + Fastify `5.12.8` (`@nestjs/platform-fastify`) modular monolith (`apps/api`) combining Pragmatic Clean Architecture, DDD, Vertical Slice Architecture, Selective CQRS (single PostgreSQL database), and API-First contracts.
- **Async Processing:** Independent NestJS Worker (`apps/worker`) with explicit `standby` / `active` / `smoke` execution modes, internal HTTP liveness/readiness probes, graceful `SIGINT`/`SIGTERM` shutdown, and distinct BullMQ (`maxRetriesPerRequest: null`) vs fast-fail probe Redis policies.
- **Database Platform:** Single Supabase PostgreSQL database organised into **12 approved logical schemas** (`platform`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting`, `config`) via Prisma `7.10.1` GA `multiSchema` + `@prisma/adapter-pg` + parameterised native SQL, workload timeout budgets, idle pool error handling, hardened `withTenantTransaction` (with `UncertainTransactionCommitError`), and canonical unified Prisma + Native SQL transaction contract (`@erp/database`).
- **Monetary Precision Standard:** `Decimal.js` + PostgreSQL `NUMERIC(p,s)` + canonical decimal-string API contracts (`@erp/contracts`, including `UnitPriceStringSchema` `NUMERIC(20,6)` and negative-zero rejection).
- **Security & Observability:** Production-safe `SWAGGER_ENABLED=false` default, strict global Helmet CSP (Swagger exception scoped exclusively to `/api/docs`), bounded `TRUST_PROXY`, health-liveness rate-limit exemption, sanitized production readiness errors, unified Fastify `genReqId` + `x-correlation-id`, Pino redaction (including Malaysian TIN, EPF, SOCSO, EIS, PCB, NRIC, passport, bank, salary, and `req.body`), event-loop lag monitor, and OpenTelemetry foundation (`@erp/observability`).

---

## Approved Phased Delivery Sequence

| Phase                    | Scope                                                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Phase 01 / 01A / 01B** | Enterprise architecture, backend foundation, independent audit, and remediation                                                                                                             |
| **Phase 02**             | Supabase PostgreSQL database architecture (12 logical schemas, RLS, least-privilege roles)                                                                                                  |
| **Phase 03**             | Authentication (Supabase JWKS), tenants, companies, branches, departments, and RBAC/SoD permissions                                                                                         |
| **Phase 04**             | Financial configuration (fiscal years, periods, FX rates, sequences) and Chart of Accounts                                                                                                  |
| **Phase 05**             | Central double-entry accounting engine (`@erp/financial-math` + `@erp/accounting-engine`)                                                                                                   |
| **Phase 06**             | General ledger and journal management (reversals, adjustments, opening balances, TB/GL)                                                                                                     |
| **Phase 07**             | Enterprise frontend design system & Next.js App Router workspace (Feature-Sliced Architecture: `app`, `widgets`, `features`, `entities`, `shared`)                                          |
| **Phase 08–13**          | Travel Sales -> IATA BSP & Airline Finance -> Treasury/AR/AP/Recon -> Operations/Payroll/Assets -> Malaysian Tax/MyInvois & Audit Centre -> Financial Intelligence & SaaS Commercialisation |

---

## Verified Toolchain Requirements

- **Node.js:** `24.18.0` (`.nvmrc` / `.node-version`; supported range `>=24.18.0 <27`)
- **pnpm:** `12.21.0` (`packageManager: "pnpm@12.21.0"`)
- **TypeScript:** `6.0.3` (strict mode; see [ADR-024](./docs/architecture/decisions/ADR-024-dependency-upgrade-strategy.md))
- **Docker (required for local PostgreSQL/Redis, container builds & Testcontainers):** Docker Desktop or Docker Engine with Compose v2

---

## Quick Start (Local Development)

```bash
# 1. Install dependencies (frozen lockfile in CI)
pnpm install

# 2. Copy safe environment template (never commit .env or real secrets)
cp .env.example .env

# 3. Optional local disposable PostgreSQL & Redis (requires Docker)
docker compose up -d postgres
docker compose --profile redis up -d

# 4. Build all workspace packages and applications
pnpm build

# 5. Launch API (default http://localhost:3001)
pnpm dev:api
# Or run compiled bundle:
pnpm --filter @erp/api start

# 6. Launch independent worker
pnpm dev:worker                    # standby mode (default, health probe on :3002)
pnpm --filter @erp/worker smoke    # one-shot init/shutdown verification
```

### Phase 01B Verification Endpoints

| Service & Endpoint                                        | Expected Behaviour                                                                                                      |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `GET http://localhost:3001/api/v1/health/live`            | `200 OK` (`httpAdapter: "fastify"`, exempt from ordinary API rate limit, requires no DB)                                |
| `GET http://localhost:3001/api/v1/health/ready`           | `200 OK` only when PostgreSQL `SELECT 1` succeeds; `503` when unconfigured/unreachable; sanitized in staging/production |
| `GET http://localhost:3001/api/docs` & `/api/docs-json`   | OpenAPI 3 / Swagger UI (enabled in `development` by default; **disabled by default in `staging`/`production`**)         |
| `GET http://localhost:3002/health/live` & `/health/ready` | Worker process liveness (with event-loop lag snapshot) & standby/active readiness                                       |

---

## Verification & Quality Commands

```bash
pnpm prisma:validate   # Validate 12-schema Prisma 7 baseline
pnpm build             # Build all packages and apps via Turborepo
pnpm typecheck         # TypeScript 6.0 strict mode across all workspaces
pnpm typecheck:root    # TypeScript 6.0 strict mode across root tests
pnpm lint              # ESLint 10 strict type-checked rules
pnpm format:check      # Prettier formatting verification
pnpm test              # Unit tests, Fastify API smoke tests & TypeScript AST architecture tests
pnpm test:integration  # Real PostgreSQL integration tests (requires local Docker)
pnpm audit --prod      # Production dependency advisory audit
```

Integration tests provision fresh local PostgreSQL containers. On Windows, if Docker Desktop is running but `docker` is absent from PATH, add its installed `resources\bin` directory to the current shell. For the per-user installation:

```powershell
$env:Path = "$(Join-Path $env:LOCALAPPDATA 'Programs\DockerDesktop\resources\bin');$env:Path"
docker version
pnpm test:integration
```

---

## Calendar email reminders

Calendar reminders use 9:00 AM Asia/Kuala_Lumpur on the calendar day before the due date. Linked supplier bills use the payable record’s due date and outstanding balance. Build the API and worker to capture reminders in `ERP_CALENDAR_CAPTURE_DIRECTORY` on localhost. The desktop synthetic workspace enables capture when started with `ERP_LOCAL_AUTHENTICATOR=1` and `ERP_DEMO_DEV=1`.

For inbox delivery, configure an active worker with a company-scoped relay identity in `ERP_CALENDAR_RELAY`. Use the same random `ERP_CALENDAR_WORKER_TOKEN` on the API and worker. Set the verified `ERP_CALENDAR_EMAIL_FROM`, Resend secret `ERP_CALENDAR_EMAIL_API_KEY` and authenticated `ERP_CALENDAR_WEB_ORIGIN` on the worker. Use HTTPS origins for inbox delivery. Keep credentials in the deployment secret store.

## Key Documentation Links

- [Permanent AI Governance Rules](./AGENTS.md)
- [Phase 01B Remediation Tracking Report](./docs/architecture/phase-01b-remediation-report.md)
- [Phase 01 / 01B Implementation Plan & Approved Roadmap](./docs/architecture/phase-01-implementation-plan.md)
- [Architecture Decision Records (ADR-001 to ADR-024)](./docs/architecture/decisions/README.md)
- [Architecture Diagrams (13 Mermaid Diagrams)](./docs/architecture/diagrams.md)
- [31 Business Module Boundaries](./docs/architecture/module-boundaries.md)
- [PostgreSQL 12-Schema & Supabase Standards](./docs/database/postgresql-and-supabase-standards.md)
- [Master Blueprint V2 Traceability Register (Itemised W01–W40, P01–P64, R001–R100)](./docs/requirements/requirements-traceability-register.md)
- [Risks, Assumptions & Gate-Classified Accounting Policy Register](./docs/requirements/risks-assumptions-and-open-decisions.md)
- [Enterprise Frontend Design System & Next.js App Router FSD](./docs/design-system/enterprise-frontend-design-system.md)
