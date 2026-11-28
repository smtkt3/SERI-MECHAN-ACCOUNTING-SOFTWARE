# ADR-020: URI API Versioning, Zod Validation and RFC 9457 Problem Details

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

An enterprise ERP consumed by an internal Next.js web workspace, future Expo mobile director app, and external integration webhooks requires predictable, non-breaking API evolution, consistent machine-readable error reporting, and strong runtime input validation that rejects malformed financial payloads before reaching business logic.

## Decision

1. Enable NestJS **URI versioning** (`VersioningType.URI`, default version `'1'`) combined with global prefix `/api`, exposing endpoints at `/api/v1/...`.
2. Use **Zod `4.6.7`** schemas in `@erp/contracts` and `@erp/config` for runtime request, response-contract, and environment validation (rejecting raw JS floats for monetary fields).
3. Standardise all error responses on **RFC 9457 Problem Details** (`application/problem+json`) via a global NestJS exception filter (`GlobalProblemDetailsFilter`), attaching `correlationId`, `code`, `instance`, `timestamp`, and structured `errors[]` while stripping stack traces in production.
4. Publish OpenAPI 3 documentation via `@nestjs/swagger@12.1.3` at `/api/docs` and `/api/docs-json` (configurable/disableable in hardened production environments).
5. Prohibit exposing Prisma ORM database models directly as HTTP request/response payloads.

## Consequences

- **Positive:** Safe non-breaking v1 -> v2 migration path, shared TypeScript + Zod contracts between backend and future Next.js frontend, consistent client error handling, and verifiable OpenAPI documentation.
- **Trade-offs:** Explicit DTO/contract mapping adds small upfront code per endpoint, paying back heavily in stability and security.
