# ADR-024: Stable Dependency Pinning and Controlled Upgrade Strategy

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Financial systems must prioritise deterministic, repeatable builds and security patching over bleeding-edge upgrades. During Phase 01 Stage A verification, blindly installing `latest` tags would have pulled `prisma@8.0.0-rc.36` (unstable release candidate), `typescript@7.0.2` (incompatible with `@nestjs/cli@12`, `@nestjs/swagger@12`, and `typescript-eslint@8.74`), and `@fastify/static@11.0.0` (peer mismatch with NestJS 12 Fastify adapter).

## Decision

1. **Pin Exact Verified Stable Versions:** Never install `alpha`, `beta`, `rc`, or unverified `latest` tags in production dependencies. Commit `pnpm-lock.yaml` and run `pnpm install --frozen-lockfile` in CI.
2. **Runtime & Package Manager Pinning:** Enforce `"packageManager": "pnpm@12.21.0"`, `.nvmrc` / `.node-version` (`24.18.0`), and `"engines": { "node": ">=24.18.0 <27" }`.
3. **Documented Future Upgrade Paths:**
   - **Node.js `24.18.0` (Maintenance LTS, EOL 2028-04-30) -> Node.js `26.x` (Active LTS, EOL 2029-04-30):** Planned upgrade once Docker CI images and host dev environments align on Node 26 LTS.
   - **TypeScript `6.0.3` -> TypeScript `7.1+`:** Deferred until `@nestjs/cli`, `@nestjs/swagger`, and `typescript-eslint` publish stable GA support for TypeScript 7's programmatic compiler API.
   - **Prisma `7.10.1` -> Prisma `8.x`:** Deferred until Prisma 8 reaches stable GA and migration compatibility is verified against Testcontainers PostgreSQL.
4. **Security Advisory Cadence:** Run `pnpm audit` in CI and on every dependency change; triage High/Critical advisories promptly with targeted lockfile updates and full regression testing.

## Consequences

- **Positive:** Zero surprise peer-dependency breakages, deterministic CI/container builds, auditable supply-chain hygiene.
- **Trade-offs:** Requires periodic scheduled maintenance PRs to stay current on security patches and LTS transitions.
