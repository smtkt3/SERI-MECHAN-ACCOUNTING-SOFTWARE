# syntax=docker/dockerfile:1.7
# =============================================================================
# Enterprise Travel Accounting ERP — API Production Dockerfile (HIGH-02)
# Multi-stage build using `turbo prune --docker` + native `pnpm deploy --prod`.
# Zero devDependencies (no testcontainers, eslint, vitest, typescript) and zero
# TypeScript source/test files in the final non-root runtime container.
# =============================================================================

FROM node:24.18.0-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate
WORKDIR /repo

FROM base AS pruner
COPY . .
RUN pnpm dlx turbo@2.11.13 prune @erp/api --docker

FROM base AS builder
# 1. Install dependencies from pruned manifests + matching pruned pnpm-lock.yaml
COPY --from=pruner /repo/out/json/ ./
RUN pnpm install --frozen-lockfile

# 2. Build @erp/api and its internal @erp/* workspace dependencies
COPY --from=pruner /repo/out/full/ ./
COPY --from=pruner /repo/tsconfig.base.json ./tsconfig.base.json
COPY --from=pruner /repo/turbo.json ./turbo.json
RUN pnpm --filter @erp/api... build

# 3. Deploy strictly production runtime bundle (excludes devDependencies & optional pino-pretty)
RUN pnpm --filter @erp/api --prod --no-optional deploy /prod/api

FROM node:24.18.0-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN addgroup -S erp && adduser -S erp -G erp

COPY --from=builder --chown=erp:erp /prod/api ./

USER erp
EXPOSE 3001
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/api/v1/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Migrations are NEVER auto-run on container startup (ADR-015).
CMD ["node", "dist/main.js"]
