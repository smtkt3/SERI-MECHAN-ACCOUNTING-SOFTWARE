# Workspace Rule 01 — Architecture, Structural Strategy & Approved Stack

Applies to all files across `apps/` and `packages/`.

## Stack Enforcement (Supersedes C#, .NET, ASP.NET Core, AWS RDS/S3/SQS & Neon)

1. **Runtime & Compiler:** Node.js LTS (`>=24.18.0 <27`, verified `v24.18.0`), TypeScript `6.0.3` strict mode (`experimentalDecorators: true`, `emitDecoratorMetadata: true`). Do NOT upgrade to TypeScript 7.0.x until NestJS CLI, `@nestjs/swagger`, and `typescript-eslint` release stable GA support.
2. **Backend:** NestJS `12.x` with `@nestjs/platform-fastify` and Fastify `5.x`. Do NOT install or switch to `@nestjs/platform-express`.
3. **Database:** PostgreSQL hosted on Supabase (NEVER Neon, MongoDB, MySQL, or Firebase), accessed via Prisma `7.10.1` (`@prisma/adapter-pg`, GA `multiSchema`) and parameterised `pg` SQL. Do NOT install `prisma@8.0.0-rc.*` or any pre-release package.
4. **Monorepo:** `pnpm` workspaces + Turborepo. Do NOT create empty placeholder `package.json` manifests for future phases.

## Permanent Structural Strategy

- **Modular Monolith + Vertical Slice Architecture:** Organise business modules under `apps/api/src/modules/<module>/` by domain and individual use-case slice—never create sprawling global `controllers/`, `services/`, or `repositories/` folders.
- **Pragmatic Clean Architecture + DDD + Selective CQRS:** Separate financial write commands (going through domain invariants and the central accounting engine) from optimised native-SQL reporting queries using one PostgreSQL database initially.
- **API-First Development:** Define Zod schemas and TypeScript contracts in `@erp/contracts` and OpenAPI documentation before implementing controllers or frontend consumers.
- **Feature-Sliced Frontend Architecture (Phase 07+ Next.js App Router):** Organise `apps/web` using adapted FSD layers (`app/`, `widgets/`, `features/`, `entities/`, `shared/`)—NEVER mix in Next.js Pages Router `pages/` conventions. Strictly follow `docs/design-system/enterprise-frontend-design-system.md`.

## Dependency Direction Rules (AST-Enforced by `tests/architecture/dependency-boundaries.test.ts`)

```text
apps/api    --> packages/config, packages/contracts, packages/database, packages/observability
apps/worker --> packages/config, packages/contracts, packages/observability (plus packages/database when outbox activates in Phase 02+)
packages/database      --> packages/config, packages/contracts
packages/observability --> packages/config, packages/contracts
packages/config        --> (zero internal @erp/* dependencies)
packages/contracts     --> (zero internal @erp/* dependencies)
```

Within every business module under `apps/api/src/modules/<module>/`:

- `domain/` MUST NOT import from `application/`, `infrastructure/`, `presentation/`, `@nestjs/*`, `fastify`, `@fastify/*`, `@prisma/*`, `pg`, `@supabase/*`, `ioredis`, or `bullmq`.
- `application/` MAY import from `domain/` and `@erp/contracts`, MUST NOT import from `presentation/`, `fastify`, or `@fastify/*`.
- `infrastructure/` MAY import from `domain/`, `application/`, `@erp/database`, `@erp/config`, `@erp/observability`, and infrastructure SDKs, MUST NOT import from `presentation/`.
- `presentation/` MAY import from `application/` and `@erp/contracts`, MUST NOT import `@prisma/*`, `pg`, or `infrastructure/`.
- **Cross-Module Boundary:** Modules MUST NOT import private internal files (`domain/`, `application/`, `infrastructure/`, `presentation/`) of another module; cross-module interaction goes strictly through a module's public entry contract (`index.ts` or `<module>.module.ts`), the central accounting engine, or outbox events.
