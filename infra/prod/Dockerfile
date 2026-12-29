# syntax=docker/dockerfile:1

FROM node:24.22.1-alpine3.24 AS base
ENV CI=true
RUN npm install --global pnpm@12.15.0 && npm cache clean --force
WORKDIR /app

FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/collab/package.json apps/collab/
COPY apps/mcp/package.json apps/mcp/
COPY apps/ops/package.json apps/ops/
COPY apps/plate-proof/package.json apps/plate-proof/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/ai/package.json packages/ai/
COPY packages/backup/package.json packages/backup/
COPY packages/contracts/package.json packages/contracts/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/i18n/package.json packages/i18n/
COPY packages/telemetry/package.json packages/telemetry/
COPY packages/testing/package.json packages/testing/
COPY packages/ui/package.json packages/ui/

FROM manifests AS prod-deps
RUN --mount=type=cache,id=physalis-pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --prod --store-dir /pnpm-store --filter '@physalis/api...' --filter '@physalis/ops...' --filter '@physalis/worker...' --filter '@physalis/collab...'

FROM manifests AS web-build
RUN --mount=type=cache,id=physalis-pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir /pnpm-store --filter '@physalis/web...'
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY packages/i18n packages/i18n
COPY packages/ui packages/ui
COPY apps/web apps/web
RUN VITE_DATA=api pnpm --filter @physalis/web run build

FROM base AS api
ENV NODE_ENV=production
COPY --from=prod-deps /app /app
COPY packages/contracts packages/contracts
COPY packages/telemetry packages/telemetry
COPY packages/db packages/db
COPY packages/core packages/core
COPY packages/backup packages/backup
COPY packages/ai packages/ai
COPY apps/mcp apps/mcp
COPY apps/api apps/api
WORKDIR /app/apps/api
USER node
EXPOSE 3001
CMD ["node", "--max-semi-space-size=8", "--memory-saver-mode", "--import", "./scripts/register-instrumentation.ts", "src/main.ts"]

FROM api AS ops
USER root
RUN apk add --no-cache postgresql18-client \
    && pg_dump --version \
    && pg_dump --version | grep -Eq '^pg_dump \(PostgreSQL\) 18\.' \
    && pg_restore --version | grep -Eq '^pg_restore \(PostgreSQL\) 18\.' \
    || { echo 'the pg_dump of the ops image is not major version 18' >&2; exit 1; }
COPY apps/ops /app/apps/ops
RUN mkdir -p /var/lib/physalis/work && chown node:node /var/lib/physalis/work && chmod 700 /var/lib/physalis/work
WORKDIR /app/apps/ops
USER node
CMD ["node", "src/scheduler/main.ts"]

FROM api AS worker
COPY apps/worker /app/apps/worker
WORKDIR /app/apps/worker
USER node
CMD ["node", "--max-semi-space-size=8", "--import", "./scripts/register-instrumentation.ts", "src/main.ts"]

FROM api AS collab
COPY apps/collab /app/apps/collab
WORKDIR /app/apps/collab
USER node
EXPOSE 3002
CMD ["node", "--max-semi-space-size=8", "--import", "./scripts/register-instrumentation.ts", "src/main.ts"]

FROM caddy:2.11.7-alpine AS web
COPY infra/prod/Caddyfile /etc/caddy/Caddyfile
COPY --from=web-build /app/apps/web/dist /srv
RUN caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile \
    && chown -R 1000:1000 /data /config
USER 1000:1000
EXPOSE 8080
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
