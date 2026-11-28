# ADR-002: Selection of NestJS 12 and Fastify 5 HTTP Adapter

- **Status:** Accepted
- **Date:** 2026-11-28
- **Supersedes:** Master Blueprint V2 ASP.NET Core proposal

## Context

An enterprise accounting ERP spanning 31 business modules requires strong architectural conventions, dependency injection, modular boundaries, guard/interceptor pipelines, OpenAPI generation, and high HTTP throughput with low serialization overhead.

## Decision

1. Use **NestJS `12.6.3`** as the enterprise backend framework.
2. Use **Fastify `5.12.8`** via `@nestjs/platform-fastify@12.6.3` as the mandatory HTTP adapter, paired with Fastify-5-compatible plugins (`@fastify/helmet@13.2.0`, `@fastify/cors@11.4.3`, `@fastify/rate-limit@11.3.0`, `@fastify/static@10.1.12`).
3. Prohibit `@nestjs/platform-express` unless an unavoidable compatibility blocker is formally documented and approved via a superseding ADR.

## Consequences

- **Positive:** Enforced modular structure across 31 domains, fast request routing/JSON handling, clean plugin isolation, native `fastify.inject()` for zero-port-conflict smoke testing, and seamless OpenAPI integration via `@nestjs/swagger@12.1.3`.
- **Trade-offs:** Fastify 5 requires object-form `listen` options (handled via NestJS `app.listen(port, host)`), explicit `@fastify/static@10.x` for Swagger UI, and Fastify-aware exception filters (`FastifyReply.status().header().send()`).
