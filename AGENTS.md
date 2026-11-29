# AGENTS.md — Permanent AI Development Governance

> **Repository:** Enterprise Travel Accounting ERP (Seri Mechan Travel Sdn. Bhd. — Multi-Tenant SaaS Foundation)
> **Scope:** Authoritative root rules governing every AI coding session in this repository.
> **Antigravity Discovery:** Automatically discovered by Antigravity at the repository root (paired with modular rules in `.agents/rules/*.md`). Keep every rule file strictly under 24,000 bytes so it is never truncated.

---

## 1. Mandatory Pre-Work Protocol

For every session, start with the [current development status](docs/architecture/current-development-status.md) and the [approved roadmap and 30-prompt crosswalk](docs/architecture/phase-01-implementation-plan.md#4-approved-multi-phase-roadmap-authoritative-sequence). Read the applicable Antigravity workspace rules even when the agent does not discover them automatically:

- [Architecture and stack](.agents/rules/01-architecture-and-stack.md)
- [Financial integrity and accounting](.agents/rules/02-financial-integrity-and-accounting.md)
- [Security and multi-tenancy](.agents/rules/03-security-and-multi-tenancy.md)
- [Database, migrations and testing](.agents/rules/04-database-migrations-and-testing.md)

Before proposing or modifying any code, schema, dependency, or infrastructure file, every AI session MUST:

1. Read this `AGENTS.md` and relevant modular rules in `.agents/rules/`.
2. Check relevant Architecture Decision Records in `docs/architecture/decisions/`.
3. Check `docs/architecture/module-boundaries.md` before adding or cross-importing modules.
4. Inspect existing packages (`packages/config`, `packages/contracts`, `packages/database`, `packages/financial-math`, `packages/observability`, `packages/permissions`) and services to avoid duplicating existing code.
5. Never alter approved architecture, technology choices, or financial invariants without first creating and obtaining approval for a new ADR.
6. For account, mapping or calendar writes, follow the [verified company lock order](docs/accounting/phase-05-accounting-engine-contract.md#2-calendar-policy-and-coa-lock-order).

---

## 2. Approved Technology Stack (Non-Negotiable)

| Layer                       | Approved Standard                                                                                                                                 | Prohibited Substitutes                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Runtime & Language          | Node.js LTS (`>=24.18.0 <27`, verified on `v24.18.0`), TypeScript `6.0.3` strict mode                                                             | C#, ASP.NET Core, .NET, Python/Go core API                                  |
| Package Manager & Monorepo  | `pnpm` (verified `12.21.0`) + Turborepo `2.11.x`                                                                                                  | `npm`, `yarn`, Nx, Lerna                                                    |
| Backend HTTP API            | NestJS `12.x` + Fastify `5.x` (`@nestjs/platform-fastify`)                                                                                        | Express (unless formally approved via ADR), raw HTTP                        |
| Validation & Contracts      | Zod `4.x`, OpenAPI/Swagger (`@nestjs/swagger`)                                                                                                    | Unvalidated DTOs, exposing Prisma models directly                           |
| Primary Database            | PostgreSQL (managed via Supabase), Prisma `7.10.x` (`@prisma/adapter-pg`, GA `multiSchema`) + parameterised Native SQL                            | MongoDB, MySQL, Firebase, Neon, AWS RDS (initial), DynamoDB                 |
| Financial Arithmetic        | `Decimal.js` + PostgreSQL `NUMERIC(p,s)` + decimal-string API contracts                                                                           | JavaScript `number`, `Number()`, `parseFloat()`, IEEE-754 floats            |
| Identity & Auth             | Supabase Auth (JWT verified via JWKS/ES256/RS256 in NestJS) + app-managed memberships/RBAC                                                        | Second password database, trusting unverified JWTs or client roles          |
| Document Storage            | Supabase Storage (private buckets, short-lived signed URLs, metadata in PostgreSQL)                                                               | Public buckets, unauthenticated file URLs                                   |
| Async & Heavy Jobs          | Transactional Outbox + Redis + BullMQ + independent NestJS Worker (`apps/worker`) + Worker Threads                                                | Synchronous heavy work in HTTP handlers, Redis as ledger                    |
| Logging & Telemetry         | Pino (`nestjs-pino`), structured log redaction, OpenTelemetry (`@opentelemetry/sdk-node`)                                                         | `console.log`, logging secrets/PII/TIN/EPF/SOCSO/passports/bank details     |
| Testing                     | Vitest, Testcontainers (real PostgreSQL), k6, Playwright (later frontend)                                                                         | Mock-only financial ledger verification                                     |
| Future Frontend (Phase 07+) | Next.js App Router, React, TypeScript strict, Tailwind, shadcn/ui, Radix, TanStack Query/Table/Virtual, Apache ECharts, RHF, Zod, Zustand, Lucide | Arbitrary UI libraries breaking `docs/design-system/`, Next.js Pages Router |
| Infrastructure              | Git, GitHub Actions, Docker, Docker Compose, Railway (or equivalent), Cloudflare                                                                  | Premature Kubernetes, microservices, sharding, read replicas                |

> **Technology Superseding Statement:** The approved **Node.js, TypeScript, NestJS, Fastify, Supabase PostgreSQL, Prisma 7, and BullMQ** stack formally **supersedes and replaces** all previous **C#, .NET, ASP.NET Core, EF Core, AWS RDS/S3/SQS, and Neon database** architecture proposals (see ADR-001 through ADR-005 and ADR-017). All business, accounting, compliance, and control requirements from the 73-page Master Blueprint V2 remain authoritative.

---

## 3. Permanent Structural Strategy & Module Boundaries

- **Approved Phased Roadmap (Strict Gate Discipline):**
  - **Phase 01 / 01A / 01B:** Enterprise architecture, backend foundation, independent audit, and remediation.
  - **Phase 02:** Supabase PostgreSQL database architecture (12 logical schemas, baseline tables, RLS, least-privilege roles).
  - **Phase 03:** Authentication (Supabase JWKS), tenants, legal companies, branches, departments, and RBAC/SoD permissions.
  - **Phase 04:** Financial configuration (fiscal years, periods, FX rates, sequences) and Chart of Accounts.
  - **Phase 05:** Central double-entry accounting engine (`@erp/financial-math` + `@erp/accounting-engine`).
  - **Phase 06:** General ledger and journal management (reversals, adjustments, opening balances, TB/GL).
  - **Phase 07:** Enterprise frontend design system & Next.js App Router workspace shell.
  - **Phase 08+:** Travel Sales, IATA/BSP & Airline Finance, Treasury/Reconciliation, Operations/Payroll/Assets, Malaysian Tax/MyInvois & Audit Centre, Financial Intelligence & SaaS Commercialisation.
- **Modular Monolith + Pragmatic Clean Architecture + DDD:**
  - Every business module under `apps/api/src/modules/<module>/` separates `domain/`, `application/`, `infrastructure/`, and `presentation/`.
  - **Domain** contains entities, value objects, invariants, domain services, events, and exceptions. **Domain MUST NOT import `application/`, `infrastructure/`, `presentation/`, NestJS, Fastify, Prisma, `pg`, Supabase, Redis, or BullMQ.**
  - **Application** contains use cases, commands/queries, transaction orchestration, authorisation checks, and repository ports. MUST NOT import `presentation/` or Fastify.
  - **Infrastructure** implements persistence (Prisma / native SQL), Supabase clients, queues, and external adapters. MUST NOT import `presentation/`.
  - **Presentation** contains thin NestJS controllers, OpenAPI annotations, Zod pipes, and HTTP mappers. MUST NOT import `@prisma/*`, `pg`, or `infrastructure/`, and MUST NEVER hold financial calculation or ledger posting logic.
- **Vertical Slice Architecture:** Inside each business module, organise significant workflows by individual use case / business capability (co-located command/query handlers, validators, DTOs) rather than sprawling global controller, service, or repository folders.
- **Selective CQRS:** Separate financial write/command paths (validated through domain invariants and the central accounting engine) from complex read/reporting queries (optimised via parameterised native SQL) where beneficial—operating against **one authoritative PostgreSQL database initially** (never introduce a second database solely for CQRS).
- **API-First Development:** Define validated Zod schemas and TypeScript contracts in `@erp/contracts` and document OpenAPI specifications before implementing endpoints or frontend consumers.
- **Feature-Sliced Frontend Architecture (Phase 07+):** Adapt Feature-Sliced Design (FSD) cleanly to **Next.js App Router** using layers `app/`, `widgets/`, `features/`, `entities/`, and `shared/` (explicitly avoiding conflicting Next.js Pages Router `pages/` conventions).
- **Central Accounting Engine Invariant:** All financial modules MUST post to the general ledger exclusively through the central accounting engine (Phase 05+). No module may directly mutate ledger tables. Future modules call the internal `JournalPostingService` with verified company context and independently issued command approval. The SQL gateway is private to accounting infrastructure. See the [Phase 05 posting contract](docs/accounting/phase-05-posting-command-contract.md).
- **No Circular Dependencies:** Enforce acyclic package/module graphs and layer/cross-module import rules via TypeScript AST tests in `tests/architecture/`.

---

## 4. Non-Negotiable Financial & Accounting Rules

1. **Monetary Precision:** Never use JS `number` arithmetic (`+`, `-`, `*`, `/`, `parseFloat`, `Number()`) for authoritative money, unit prices, FX rates, tax rates, percentages, or quantities. Use `@erp/financial-math` (isolated `Decimal.clone` configured by `FINANCIAL_WORKING_PRECISION` at 80 significant digits for calculations from exact strings), PostgreSQL `NUMERIC(p,s)`, and canonical decimal-string API fields (rejecting negative zero and scientific notation).
2. **Double-Entry Invariant:** Every posted journal MUST balance (`SUM(base_debit) === SUM(base_credit)`) in the legal company's base currency, enforced atomically inside PostgreSQL transactions and database constraints.
3. **Immutability of Posted Transactions:** Posted journals MUST NEVER be silently edited or deleted. Corrections use linked reversals, adjustment journals, credit notes, or debit notes with full history preserved.
4. **Period Locking:** Enforced inside the same database transaction as journal posting to prevent close-vs-post race conditions. Backdating requires explicit privilege and audit reason.
5. **Concurrency, Idempotency & Uncertain Commits:** Protect wallet deductions, credit-limit reservations, journal posting, payment allocation, webhook ingestion, and BSP imports with PostgreSQL ACID transactions, row-level locking (`SELECT ... FOR UPDATE`), unique idempotency keys, and transactional outbox commits. Never rely on Redis or eventual consistency for financial invariants. Never blindly auto-retry an uncertain `COMMIT` failure without reconciling via idempotency keys and authoritative DB state.
6. **Travel Accounting Separation:** Keep booking, payment, ticket issuance, service fulfilment, supplier settlement, accounting recognition, refund, reconciliation, and e-Invoice states independent. Payment != ticket issued; PNR != ticket issued; customer advances and B2B wallet top-ups are liabilities, never revenue; airline deposits are assets, never expenses; GBV != statutory revenue; BSP payable != direct airline payable.
7. **No Invented Policies or Statutory Rates:** Never invent Malaysian accounting policies (MPERS vs MFRS, principal vs agent, lease/investment classification) or statutory tax/payroll rates (SST, EPF, SOCSO, EIS, PCB, HRD Corp, LHDN MyInvois rules). All rates and policies must be effective-dated, configurable, and flagged for qualified Malaysian accountant / tax adviser sign-off.

---

## 5. Multi-Tenancy, Security & Audit Trail

- **Hierarchy:** `Platform -> Tenant -> Legal Company -> Branch / Department`. Each legal company maintains isolated COA, fiscal years, periods, base currency, tax profile, numbering sequences, subledgers, and GL.
- **Zero Client Trust & Deny-By-Default Guards:** Never trust `tenantId`, `companyId`, `branchId`, `role`, or `user_metadata` sent by a client. Global NestJS guards (`JwtAuthenticationGuard` via `jose` `ES256`/`RS256` JWKS -> `ScopeResolutionGuard` via non-recursive `platform.resolve_user_memberships` -> `PermissionGuard` -> `MfaAssuranceGuard` enforcing `aal2` on sensitive actions) deny by default; `@Public()` is restricted strictly to `/api/v1/health/live` and `/api/v1/health/ready`. Business use cases also enforce `@erp/permissions` delegation, anti-escalation, and SoD policy contracts.
- **Hardened Fail-Closed Database Isolation:** Propagate verified scope via `AsyncLocalStorage` and bind transaction-scoped `SET LOCAL` variables (`app.current_tenant_id`, explicit `app.current_scope_level` `'tenant'|'company'|'branch'`, `app.current_company_id`, `app.current_branch_id`, `app.current_actor_id`) inside the **same** DB transaction (`executeUnifiedPrismaTenantTransaction` / `withTenantTransaction`). Missing scope level, absent `companyId`, or absent `branchId` MUST ALWAYS fail closed — never silently widen scope. Never leak context across pooled connections.
- **Least Privilege & HTTP Hardening:** Separate runtime DB role (`erp_app_runtime`, `NOBYPASSRLS`, zero DDL, zero `DELETE` on org/identity/audit/config/accounting tables, zero direct `external_identities` access [+ `FORCE RLS`], `SELECT`-only on `permissions`, global `users`, `config.currencies`, `accounting.account_templates`/`items`, `SELECT, INSERT`-only on `audit.security_events`, `audit.financial_configuration_events`, and `accounting.account_template_applications`) and migration DB role (`erp_migrator`, non-superuser). Tenant suspension mutates `tenant_memberships.status` ONLY; global user suspension requires active Platform Super Admin + MFA `aal2`. Never expose the 12 ERP schemas via Supabase public Data API (`anon`/`authenticated`). Disable Swagger by default in staging/production; lock `MFA_ENFORCEMENT_MODE=enforced`, HTTPS JWKS, and prohibit `INVITATION_DELIVERY_MODE=local_capture` in staging/production; never set unrestricted `TRUST_PROXY=true`.
- **Secrets & Redaction:** Never commit `.env`, passwords, JWT secrets, Supabase `service_role` keys, or real credentials. Pino redaction MUST strip auth headers, cookies, `req.body`, tokens, passwords, bank accounts, card numbers, passports, NRIC, Malaysian TIN/EPF/SOCSO/EIS/PCB IDs, and salaries.
- **Audit Separation:** Keep application logs, security audit logs, financial audit trails (append-only in `audit` schema), and accounting transaction histories distinct, supporting Companies Act 2016 s245 (>= 7-year retention) and legal holds. Never claim a DB table alone gives absolute immutability.

---

## 6. Database, 12 Logical Schemas & Supabase Safety

- **Single Authoritative Multi-File Prisma Schema & 12 Logical Schemas:** Maintain one Prisma schema folder (`packages/database/prisma/` with `schema.prisma` + domain `models/*.prisma`, Prisma `7.10.1` GA `multiSchema`) and one controlled migration history (`packages/database/prisma/migrations/`) covering the **12 approved logical PostgreSQL schemas** within one physical database:
  `platform`, `accounting`, `travel`, `airlines`, `finance`, `business`, `assets`, `compliance`, `audit`, `integration`, `reporting`, `config`.
  Never create empty `.prisma` model files for unimplemented future phases.
- **Primary Keys & Composite Ownership:** Use PostgreSQL `UUID` primary keys generated via Prisma `@default(uuid(7))` (RFC 9562 time-ordered UUIDv7, zero PG extensions required) — never human-readable document numbers. Enforce composite tenant/company ownership FKs (`(tenant_id, company_id) -> platform.companies(tenant_id, id)`) with `ON DELETE RESTRICT` (never cascade-delete authoritative records).
- **3-Role Separation, Zero-Extension Triggers & Fail-Closed RLS:** Separate `postgres` (bootstrap admin only), `erp_migrator` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`, owns all 12 schemas & runs Prisma Migrate), and `erp_app_runtime` (`NOSUPERUSER NOBYPASSRLS`, zero DDL, zero `_prisma_migrations` access). Enforce non-overlapping date ranges and cycle-free COA reparenting via zero-extension advisory-locked (`pg_advisory_xact_lock`) triggers (PG 17.12 compatible without `btree_gist`). Enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` using `SECURITY INVOKER` helpers (`platform.current_tenant_id()`, `platform.current_scope_level()`, `platform.matches_optional_company_scope(uuid)`) that fail closed on missing/empty/malformed context and block branch-to-company writes. Never expose the 12 schemas to Supabase PostgREST (`anon`/`authenticated`) or modify `auth`/`storage`.
- **Least-Privilege Schema Grants:** Never grant blanket `INSERT, UPDATE, DELETE` across all schemas. `audit` tables receive append-only (`SELECT, INSERT`) runtime access; posted `accounting` ledger tables prohibit `DELETE` and block `UPDATE` via immutability triggers.
- **Connection Pooling, Shadow Safety & Timeouts:** Persistent NestJS runtime uses Direct Connection (IPv6) or Supavisor Session Pooler (`DATABASE_URL`, port `5432`, IPv4+IPv6; Transaction Pooler port `6543` + `?pgbouncer=true` evaluated for high-concurrency scale-out); Prisma Migrate uses Direct/Session connection (`DIRECT_DATABASE_URL`, port `5432`, strictly rejecting port `6543`) via `prisma.config.ts`; enforce strict TLS verification (`DATABASE_SSL_ROOT_CERT_PATH` for Supabase Root CA); optional `SHADOW_DATABASE_URL` is strictly restricted to local disposable PostgreSQL hosts only (never Supabase). Always attach `pool.on('error')` and enforce explicit connect/statement/query timeouts.
- **Unified Prisma + Native SQL Atomicity:** When combining Prisma ORM model operations and native SQL in one unit of work, BOTH MUST execute inside the same Prisma interactive `$transaction` via `executeUnifiedPrismaTenantTransaction` using parameterised `Prisma.sql` (prohibiting `$executeRawUnsafe` for untrusted inputs). Never borrow a separate `pg.PoolClient` outside an active Prisma transaction while claiming atomicity.
- **Forbidden Practices:** NEVER disable TLS certificate verification for non-local databases; NEVER run migrations on API startup; NEVER run local dev seeds (`db:seed:dev`) against staging/production or non-local hosts; NEVER execute `prisma db push` in staging/production; NEVER execute `prisma migrate reset` on shared/remote databases; NEVER connect to remote/production Supabase without explicit user authorisation.

---

## 7. API, Performance & Worker Standards

- Versioned REST routes under `/api/v1/...`; RFC 9457 Problem Details (`application/problem+json`); unified Fastify `genReqId` + `x-correlation-id`; explicit CORS allowlist; strict global `@fastify/helmet`; bounded Fastify timeouts; health liveness exempted from ordinary API rate limits.
- Never leak stack traces or internal DB host/port details in production responses (including `/api/v1/health/ready`).
- Liveness (`/api/v1/health/live`) verifies process health without remote dependencies. Readiness (`/api/v1/health/ready`) actively probes mandatory dependencies, distinguishes `configured` from verified `up`, and MUST return `503` whenever PostgreSQL is unconfigured or unreachable.
- Offload heavy CSV/BSP/PDF/Excel/payroll/reconciliation work to `apps/worker` (explicit `standby`/`active`/`smoke` modes; BullMQ `maxRetriesPerRequest: null` distinct from fast-fail probe clients) + Worker Threads.

---

## 8. Dependency, Testing & Honesty Discipline

- Pin exact verified stable versions (`alpha`/`beta`/`rc`/`latest` prohibited). Commit `pnpm-lock.yaml` when authorised. Keep production Docker images free of `devDependencies` via `turbo prune` + `pnpm deploy --prod`.
- TypeScript `strict: true` + `noUncheckedIndexedAccess` + `noImplicitOverride` + `noFallthroughCasesInSwitch`. Never silence errors (`@ts-ignore`, `@ts-expect-error`, blanket `eslint-disable`) or weaken tests to go green.
- Financial persistence, concurrency, and RLS isolation invariants MUST be tested against real PostgreSQL (Testcontainers / disposable PostgreSQL).
- **Honesty Rule:** Never claim untested features, unbuilt Docker images, unconnected telemetry, or skipped PostgreSQL tests have passed. Clearly distinguish _Completed/Resolved and verified_, _Implemented but unverified_, _Planned_, _Deferred_, and _Blocked_.
- Do not proceed past the active authorised phase without explicit user approval.
