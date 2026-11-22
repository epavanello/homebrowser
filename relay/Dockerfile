# Homebrowser relay: SvelteKit (adapter-node) + the WebSocket hub, one Node process.
# Build context: the repository root.
#   docker build -f relay/Dockerfile -t homebrowser-relay .

FROM node:24-bookworm-slim AS build
# git reads the code version at build time; it stays in this stage (not in the runtime image)
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV CI=true PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY protocol/package.json protocol/
COPY relay/package.json relay/
COPY daemon/package.json daemon/
RUN corepack enable && pnpm install --frozen-lockfile --filter relay...
COPY protocol protocol
# Community plugins are bundled into the server at build time
COPY plugins plugins
COPY relay relay
# The code version shown to the owner (vite.config.ts bakes it into the server): from the build
# context's .git when there is one (the wildcard copies it only if present, into /tmp/gitdir),
# else the SOURCE_COMMIT / SOURCE_COMMIT_DATE build args, else "unknown"
ARG SOURCE_COMMIT=
ARG SOURCE_COMMIT_DATE=
COPY package.json .gi[t] /tmp/gitdir/
RUN GIT_DIR=/tmp/gitdir pnpm --filter relay build

# Production dependencies only (externals of the server bundle: libSQL, ws, …)
FROM node:24-bookworm-slim AS deps
WORKDIR /app
ENV CI=true PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY protocol/package.json protocol/
COPY relay/package.json relay/
COPY daemon/package.json daemon/
RUN corepack enable && pnpm install --frozen-lockfile --prod --filter relay --ignore-scripts

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 DATABASE_URL=file:/data/relay.db \
	ADDRESS_HEADER=X-Real-IP BODY_SIZE_LIMIT=1M
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=deps --chown=node:node /app/relay/node_modules ./relay/node_modules
COPY --from=build --chown=node:node /app/relay/build ./relay/build
COPY --from=build --chown=node:node /app/relay/drizzle ./relay/drizzle
COPY --from=build --chown=node:node /app/relay/deploy ./relay/deploy
COPY --from=build --chown=node:node /app/relay/server.js /app/relay/package.json ./relay/
WORKDIR /app/relay
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
	CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Migrations are idempotent: applied on every start, then the server
CMD ["sh", "-c", "node deploy/migrate.mjs && exec node server.js"]
