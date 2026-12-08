# Architecture Decision Records (ADR Index)

> All architectural changes require a formal ADR before implementation. Never reverse or silently bypass an accepted ADR without publishing a superseding ADR approved by the engineering lead.

| ADR                                                          | Title                                                                 | Status   | Supersedes / Notes                                               |
| ------------------------------------------------------------ | --------------------------------------------------------------------- | -------- | ---------------------------------------------------------------- |
| [ADR-001](./ADR-001-nodejs-and-typescript.md)                | Selection of Node.js LTS and TypeScript Strict Mode                   | Accepted | Supersedes Blueprint V2 C#/.NET proposal                         |
| [ADR-002](./ADR-002-nestjs-and-fastify.md)                   | Selection of NestJS 12 and Fastify 5 HTTP Adapter                     | Accepted | Supersedes Blueprint V2 ASP.NET Core; prohibits Express          |
| [ADR-003](./ADR-003-postgresql-primary-database.md)          | Selection of PostgreSQL as Authoritative Financial Database           | Accepted | Aligned with Blueprint V2                                        |
| [ADR-004](./ADR-004-supabase-managed-platform.md)            | Selection of Supabase as Managed PostgreSQL, Auth & Storage Platform  | Accepted | Supersedes Blueprint V2 AWS RDS/S3/OIDC proposal                 |
| [ADR-005](./ADR-005-prisma-and-native-sql.md)                | Hybrid Persistence: Prisma 7 ORM and Parameterised Native SQL         | Accepted | Supersedes Blueprint V2 EF Core; pins Prisma 7.10.1              |
| [ADR-006](./ADR-006-modular-monolith-architecture.md)        | Modular Monolith Architecture with Future Extraction Readiness        | Accepted | Aligned with Blueprint V2; prohibits premature microservices     |
| [ADR-007](./ADR-007-monorepo-architecture.md)                | pnpm Workspaces and Turborepo Monorepo Architecture                   | Accepted | Lean Phase 01 package set                                        |
| [ADR-008](./ADR-008-domain-and-application-boundaries.md)    | Pragmatic Clean Architecture & DDD Layer Boundaries                   | Accepted | Enforced by automated architecture tests                         |
| [ADR-009](./ADR-009-multi-tenant-database-strategy.md)       | Multi-Tenant & Multi-Company Isolation with PostgreSQL RLS            | Accepted | Transaction-scoped `SET LOCAL` + `AsyncLocalStorage`             |
| [ADR-010](./ADR-010-monetary-precision-and-decimaljs.md)     | Monetary Precision, Decimal.js, PostgreSQL NUMERIC & String Contracts | Accepted | Zero IEEE-754 float math                                         |
| [ADR-011](./ADR-011-double-entry-accounting-architecture.md) | Central Double-Entry Accounting Engine & Immutable Ledger             | Accepted | Single posting gateway for all 31 modules                        |
| [ADR-012](./ADR-012-authentication-and-authorisation.md)     | Supabase Auth JWKS Verification & App-Managed RBAC/SoD                | Accepted | Single IdP; zero client-trust scope resolution                   |
| [ADR-013](./ADR-013-database-connection-pooling.md)          | Supabase Supavisor Connection Pooling & Dual-URL Strategy             | Accepted | Session or Direct (5432), separate runtime and migration roles   |
| [ADR-014](./ADR-014-financial-audit-trail-architecture.md)   | Four-Stream Financial Audit Trail & Statutory Retention               | Accepted | Companies Act 2016 s245 & future tamper-evident archival         |
| [ADR-015](./ADR-015-database-migration-strategy.md)          | Controlled Prisma Migrate Strategy & Migration Safety                 | Accepted | Single schema, separate credentials, no boot auto-migrate        |
| [ADR-016](./ADR-016-transactional-outbox.md)                 | Transactional Outbox Pattern for Reliable Domain Events               | Accepted | Atomic ledger + outbox commit                                    |
| [ADR-017](./ADR-017-redis-and-bullmq.md)                     | Redis & BullMQ for Durable Non-Authoritative Job Queues               | Accepted | Supersedes Blueprint V2 AWS SQS; optional in Phase 01            |
| [ADR-018](./ADR-018-independent-worker-processes.md)         | Independent NestJS Worker Application & Node.js Worker Threads        | Accepted | Protects API event loop from heavy financial workloads           |
| [ADR-019](./ADR-019-financial-document-storage.md)           | Private Supabase Storage Buckets & PostgreSQL Evidence Registry       | Accepted | Short-lived signed URLs + SHA-256 checksums + legal holds        |
| [ADR-020](./ADR-020-api-versioning-and-contracts.md)         | URI API Versioning, Zod Validation & RFC 9457 Problem Details         | Accepted | `/api/v1`, OpenAPI 3, decimal-string contracts                   |
| [ADR-021](./ADR-021-testing-strategy.md)                     | Multi-Layer Testing Strategy with Vitest & Real PostgreSQL            | Accepted | Real PG via Testcontainers for financial integrity               |
| [ADR-022](./ADR-022-observability-and-telemetry.md)          | Structured Pino Logging, Redaction & OpenTelemetry Foundation         | Accepted | Strict PII/secret redaction + honest health probes               |
| [ADR-023](./ADR-023-infrastructure-scalability.md)           | Pragmatic Container Hosting & Evidence-Driven Scaling Path            | Accepted | Railway + Cloudflare first; no premature Kubernetes              |
| [ADR-024](./ADR-024-dependency-upgrade-strategy.md)          | Stable Dependency Pinning & Controlled Upgrade Governance             | Accepted | Rejects RC/alpha/beta; documents TS 6 -> 7 & Node 24 -> 26 paths |
| [ADR-025](./ADR-025-web-session-and-api-transport.md)        | Web session and API transport                                         | Accepted | Same-origin Next.js BFF with an opaque server session            |
| [ADR-026](./ADR-026-local-hq-finance-onboarding.md) | First finance staff for the local HQ replacement | Accepted | Company-scoped enrollment and temporary setup access |
| [ADR-032](./ADR-032-direct-posting-for-confirmed-ticket-sales.md) | Direct posting for confirmed ticket sales | Accepted | Independently approved company policy and scoped posting service |
