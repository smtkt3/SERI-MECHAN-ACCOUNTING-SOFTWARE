# syntax=docker/dockerfile:1.7
# =============================================================================
# Enterprise Travel Accounting ERP — Worker Production Dockerfile (HIGH-02)
# Multi-stage build using `turbo prune --docker` + native `pnpm deploy --prod`.
# Zero devDependencies and zero TypeScript source/test files in final container.
# =============================================================================

FROM node:24.18.0-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate
WORKDIR /repo

FROM base AS pruner
COPY . .
RUN pnpm dlx turbo@2.11.13 prune @erp/worker --docker

FROM base AS builder
COPY --from=pruner /repo/out/json/ ./
RUN pnpm install --frozen-lockfile

COPY --from=pruner /repo/out/full/ ./
COPY --from=pruner /repo/tsconfig.base.json ./tsconfig.base.json
COPY --from=pruner /repo/turbo.json ./turbo.json
RUN pnpm --filter @erp/worker... build

RUN pnpm --filter @erp/worker --prod --no-optional deploy /prod/worker

FROM node:24.18.0-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN addgroup -S erp && adduser -S erp -G erp

COPY --from=builder --chown=erp:erp /prod/worker ./

USER erp
EXPOSE 3002
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.WORKER_HEALTH_PORT || 3002) + '/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/main.js"]
