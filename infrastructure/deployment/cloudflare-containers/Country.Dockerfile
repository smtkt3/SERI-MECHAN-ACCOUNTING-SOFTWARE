# syntax=docker/dockerfile:1.7
# Build from the reviewed repository root. No runtime credentials are build arguments.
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
# Keep the API layer reusable. Only the shared Next app needs a country-specific build.
ARG APP_EDITION
RUN case "$APP_EDITION" in \
      MY) pnpm --filter @erp/web... build ;; \
      BD) ERP_PRIVATE_STAGING=BD pnpm --filter @erp/web... build ;; \
      *) echo 'Set APP_EDITION to MY or BD.' >&2; exit 1 ;; \
    esac

FROM node:24.18.0-alpine AS runtime
ARG APP_EDITION
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000
WORKDIR /app
RUN addgroup -S erp && adduser -S erp -G erp
COPY --from=build --chown=erp:erp /prod/api ./api
COPY --from=build --chown=erp:erp /repo/apps/web/.next/standalone ./web
COPY --from=build --chown=erp:erp /repo/apps/web/.next/static ./web/apps/web/.next/static
COPY --chown=erp:erp infrastructure/deployment/cloudflare-containers/start.mjs \
    infrastructure/deployment/cloudflare-containers/start-country.mjs \
    infrastructure/deployment/cloudflare-containers/profile.mjs \
    infrastructure/deployment/cloudflare-containers/verify-runtime.mjs ./
USER erp
RUN node verify-runtime.mjs "$APP_EDITION"
EXPOSE 3000
STOPSIGNAL SIGTERM
CMD ["node", "start.mjs"]
