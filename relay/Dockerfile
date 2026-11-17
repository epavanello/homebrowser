# Homebrowser relay: SvelteKit (adapter-node) + the WebSocket hub, one Node process.
# Build context: the repository root.
#   docker build -f relay/Dockerfile -t homebrowser-relay .

FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV CI=true PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY protocol/package.json protocol/
COPY relay/package.json relay/
COPY daemon/package.json daemon/
RUN corepack enable && pnpm install --frozen-lockfile --filter relay...
COPY protocol protocol
COPY relay relay
RUN pnpm --filter relay build
# Production dependencies only, hoisted into a standalone folder
RUN pnpm --filter relay deploy --legacy --prod /out \
	&& cp -r relay/build relay/drizzle relay/server.js /out/ \
	&& mkdir -p /out/deploy && cp relay/deploy/migrate.mjs /out/deploy/

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 DATABASE_URL=file:/data/relay.db \
	ADDRESS_HEADER=X-Real-IP BODY_SIZE_LIMIT=1M
COPY --from=build --chown=node:node /out ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
	CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Migrations are idempotent: applied on every start, then the server
CMD ["sh", "-c", "node deploy/migrate.mjs && exec node server.js"]
