# ADR-001: Selection of Node.js LTS and TypeScript Strict Mode

- **Status:** Accepted
- **Date:** 2026-11-28
- **Supersedes:** Master Blueprint V2 technical suggestion of C# / .NET

## Context

We are building an Enterprise Travel Accounting ERP for Seri Mechan Travel Sdn. Bhd. with future multi-tenant SaaS commercialisation. The approved technology strategy standardises on a single TypeScript language across backend API, background workers, shared contracts, future Next.js web workspace, and future Expo mobile application.

During Stage A verification:

- Local verified Node.js runtime is **`v24.18.0`** (Node.js 24 Krypton, Maintenance LTS until 2028-04-30; Node.js 26 Lithium entered Active LTS on 2026-10-28 until 2029-04-30).
- `typescript@latest` is `7.0.2`, which removes the legacy Node programmatic Compiler API needed by `@nestjs/cli@12.0.15`, `@nestjs/swagger@12.1.3`, and `typescript-eslint@8.74.0`.

## Decision

1. Standardise on **Node.js LTS** (`engines.node: ">=24.18.0 <27"`, pinned `.nvmrc` / `.node-version` to `24.18.0` matching the verified host toolchain, with a documented upgrade path to Node 26 Active LTS in ADR-024).
2. Standardise on **TypeScript `6.0.3`** (latest compatible stable release satisfying `@nestjs/swagger`, `@nestjs/cli`, and `typescript-eslint`) with `strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true`, `noFallthroughCasesInSwitch: true`, `experimentalDecorators: true`, and `emitDecoratorMetadata: true`.
3. Do NOT use C#, ASP.NET Core, or .NET.

## Consequences

- **Positive:** Unified full-stack TypeScript contracts (`@erp/contracts`), rich ecosystem for NestJS/Fastify/Prisma/Next.js, strong compile-time defect prevention, zero compiler API conflicts.
- **Trade-offs:** JavaScript lacks a built-in decimal primitive and runs a single-threaded event loop; both are explicitly mitigated by mandatory `Decimal.js` + PostgreSQL `NUMERIC` (ADR-010) and independent workers + Node.js Worker Threads (ADR-018).
