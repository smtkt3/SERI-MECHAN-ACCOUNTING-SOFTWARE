# ADR-007: pnpm Workspaces and Turborepo Monorepo Architecture

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

The ERP platform spans multiple deployable runtimes (`apps/api`, `apps/worker`, future `apps/web`, future `apps/mobile`) that must share strict TypeScript contracts, environment validation, database access primitives, observability utilities, and future financial math/accounting packages without version drift.

## Decision

1. Use **`pnpm@12.21.0`** workspaces (`pnpm-workspace.yaml`) with strict dependency isolation and committed `pnpm-lock.yaml`.
2. Use **Turborepo `2.11.13`** (`turbo.json`) to orchestrate cached, dependency-ordered `build`, `typecheck`, `lint`, and `test` pipelines.
3. Follow a **lean initialisation policy**: initialise ONLY packages genuinely required for Phase 01 (`apps/api`, `apps/worker`, `packages/config`, `packages/contracts`, `packages/database`, `packages/observability`). Reserve future directories (`apps/web`, `apps/mobile`, `packages/accounting-engine`, `packages/financial-math`, etc.) via `README.md` notes without empty `package.json` manifests.

## Consequences

- **Positive:** Atomic cross-package contract changes, fast incremental CI via Turborepo task caching, strict prevention of phantom dependencies by pnpm, clean repository without boilerplate clutter.
- **Trade-offs:** Requires explicit workspace dependency graph discipline verified by automated architecture tests.
