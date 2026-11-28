# ADR-008: Pragmatic Clean Architecture, DDD, Vertical Slices, Selective CQRS and Feature-Sliced Frontend

- **Status:** Accepted (Updated Phase 01B)
- **Date:** 2026-11-28

## Context

Financial business rules (double-entry balancing, credit exposure formulas, ticket exchange chains, Malaysian tax classification, period-lock invariants) must remain testable, readable, and decoupled from HTTP transport or ORM details, without creating sprawling global controller/service/repository folders or over-engineered CQRS infrastructure.

## Decision

1. **Pragmatic Clean Architecture + DDD Layers per Module:** Every business module under `apps/api/src/modules/<module>/` separates:
   - **`domain/`**: Pure TypeScript entities, value objects, financial invariants, domain services, domain events, and domain exceptions. **Strictly zero imports** of `application/`, `infrastructure/`, `presentation/`, NestJS, Fastify, Prisma, `pg`, Supabase, Redis, or BullMQ.
   - **`application/`**: Focused use cases (commands/queries), authorisation & scope checks, transaction boundaries, and narrow repository ports. MUST NOT import `presentation/` or Fastify.
   - **`infrastructure/`**: Prisma/native SQL persistence implementations, Supabase adapters, outbox persistence, and external integration clients. MUST NOT import `presentation/`.
   - **`presentation/`**: Thin NestJS controllers, Zod validation pipes, OpenAPI decorators, guards, and HTTP DTO mappers. MUST NOT import `@prisma/*`, `pg`, or `infrastructure/`.
2. **Vertical Slice Architecture:** Within complex business modules, organise significant workflows by individual business use case (co-locating command/query handlers, request/response schemas, and slice tests) rather than oversized multi-purpose services.
3. **Selective CQRS (Single PostgreSQL Database):** Separate financial write/command operations (validated through domain invariants and the central accounting engine) from complex reporting/ageing read queries (optimised via parameterised native SQL) where beneficial—operating on **one authoritative PostgreSQL database initially** without introducing a second CQRS database or heavy CQRS bus framework.
4. **API-First Development:** Define Zod schemas and TypeScript contracts in `@erp/contracts` and OpenAPI specs before implementing endpoints or frontend clients.
5. **Feature-Sliced Frontend Architecture (Phase 07+):** Adapt Feature-Sliced Design to **Next.js App Router** using layers `app/`, `widgets/`, `features/`, `entities/`, and `shared/` (never Next.js Pages Router `pages/`).

## Consequences

- **Positive:** Pure domain unit tests without framework boot; clear use-case ownership; AST-enforced architectural boundaries (`tests/architecture/dependency-boundaries.test.ts`); consistent full-stack vertical organisation.
- **Trade-offs:** Requires disciplined DTO mapping and public module entry contracts instead of private cross-module imports.
