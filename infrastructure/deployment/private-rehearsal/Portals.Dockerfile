# syntax=docker/dockerfile:1.7
# Private testing uses the pinned Next.js compiler and separate standalone images.
FROM node:24.18.0-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate
WORKDIR /repo

FROM base AS pruner
COPY . .
RUN pnpm dlx turbo@2.11.13 prune @erp/web --docker

FROM base AS build
COPY --from=pruner /repo/out/json/ ./
RUN pnpm install --frozen-lockfile
COPY --from=pruner /repo/out/full/ ./
COPY --from=pruner /repo/tsconfig.base.json ./tsconfig.base.json
COPY --from=pruner /repo/turbo.json ./turbo.json
RUN pnpm --filter '@erp/web^...' build
ARG PORTAL
COPY --from=staging overlay.mjs /repo/overlay.mjs
COPY --from=staging private-hook.ts /repo/private-hook.ts
RUN node overlay.mjs "$PORTAL"
RUN if [ "$PORTAL" = "web" ]; then pnpm --filter @erp/web build; else \
    cd apps/web/$PORTAL && \
    sed -i "/^export default {/a\  output: 'standalone'," next.config.mjs && \
    node ../node_modules/next/dist/bin/next build --webpack; fi
RUN if [ "$PORTAL" = "web" ]; then cd apps/web; else cd apps/web/$PORTAL; fi && \
    cp -a .next/standalone /out && \
    cp -a .next/static /out/${PWD#/repo/}/.next/static && \
    ln -s "${PWD#/repo/}/server.js" /out/boot.js

FROM node:24.18.0-alpine AS runtime
ARG PORTAL
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=127.0.0.1
WORKDIR /app
COPY --from=build --chown=node:node /out/ ./
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "boot.js"]
