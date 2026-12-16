# syntax=docker/dockerfile:1.7
FROM node:24.18.0-alpine AS base
ENV PNPM_HOME=/pnpm NEXT_TELEMETRY_DISABLED=1
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate
WORKDIR /repo

FROM base AS prune
COPY . .
RUN pnpm dlx turbo@2.11.13 prune @erp/api @erp/web --docker

FROM base AS build
COPY --from=prune /repo/out/json/ ./
RUN pnpm install --frozen-lockfile
COPY --from=prune /repo/out/full/ ./
COPY --from=prune /repo/tsconfig.base.json /repo/turbo.json ./
RUN pnpm --filter @erp/api... build && pnpm --filter @erp/api --prod --no-optional deploy /prod/api
RUN pnpm --filter @erp/web... build

FROM node:24.18.0-alpine AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000
WORKDIR /app
RUN addgroup -S erp && adduser -S erp -G erp
COPY --from=build --chown=erp:erp /prod/api ./api
COPY --from=build --chown=erp:erp /repo/apps/web/.next/standalone ./web
COPY --from=build --chown=erp:erp /repo/apps/web/.next/static ./web/apps/web/.next/static
COPY --chown=erp:erp infrastructure/deployment/subscribers/start.mjs ./
USER erp
EXPOSE 3000
STOPSIGNAL SIGTERM
CMD ["node", "start.mjs"]
