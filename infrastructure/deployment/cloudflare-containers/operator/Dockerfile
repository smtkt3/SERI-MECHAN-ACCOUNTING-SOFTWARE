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
RUN pnpm --filter '@erp/web^...' build && cd apps/web/super-admin && \
    sed -i "/^export default {/a\  output: 'standalone'," next.config.mjs && \
    node ../node_modules/next/dist/bin/next build --webpack

FROM node:24.18.0-alpine AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /prod/api ./api
COPY --from=build --chown=node:node /repo/apps/web/super-admin/.next/standalone ./web
COPY --from=build --chown=node:node /repo/apps/web/super-admin/.next/static ./web/apps/web/super-admin/.next/static
# Only the dedicated operator console can be launched from this image.
COPY --chown=node:node infrastructure/deployment/cloudflare-containers/profile.mjs ./
COPY --chown=node:node infrastructure/deployment/cloudflare-containers/operator/profile.mjs infrastructure/deployment/cloudflare-containers/operator/start.mjs ./operator/
USER node
EXPOSE 3000
STOPSIGNAL SIGTERM
CMD ["node", "operator/start.mjs"]
