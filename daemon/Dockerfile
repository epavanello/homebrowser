# Homebrowser daemon: Google Chrome (Chromium where Chrome has no build) on a virtual display,
# driven by patchright, dialling out to the relay. Build context: the repository root.
#   docker build -f daemon/Dockerfile -t homebrowser-daemon .

FROM node:24-bookworm-slim AS deps
WORKDIR /app
ENV CI=true PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY protocol/package.json protocol/
COPY daemon/package.json daemon/
COPY relay/package.json relay/
RUN corepack enable && pnpm install --frozen-lockfile --prod --filter daemon...

# The code version (commit and date), baked into daemon/version.json: the image has no git. From
# the build context's .git when there is one (the wildcard copies it only if present), else the
# SOURCE_COMMIT / SOURCE_COMMIT_DATE build args. Git stays in this stage.
FROM node:24-bookworm-slim AS version
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
ARG SOURCE_COMMIT=
ARG SOURCE_COMMIT_DATE=
COPY package.json .gi[t] /tmp/gitdir/
RUN found="$(git --git-dir=/tmp/gitdir log -1 --format='%H %cI' 2>/dev/null || true)"; \
	commit="${found%% *}"; date="${found#* }"; \
	[ -n "$found" ] || { commit="$SOURCE_COMMIT"; date="$SOURCE_COMMIT_DATE"; }; \
	node -e 'const [commit, date] = process.argv.slice(1); require("fs").writeFileSync("/version.json", JSON.stringify({ commit: commit || null, date: date || null }) + "\n")' "$commit" "$date" \
	&& cat /version.json

FROM node:24-bookworm-slim AS runtime
# Browser, virtual display, fonts (emoji and CJK too: pages render like on a desktop)
RUN apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates curl gnupg xvfb dumb-init tzdata \
		fonts-liberation fonts-noto-core fonts-noto-color-emoji fonts-noto-cjk \
	&& curl -fsSL https://dl.google.com/linux/linux_signing_key.pub \
		| gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
	&& arch="$(dpkg --print-architecture)" \
	&& if [ "$arch" = arm64 ]; then repo=chrome-stable; else repo=chrome; fi \
	&& echo "deb [arch=$arch signed-by=/usr/share/keyrings/google-chrome.gpg] https://dl.google.com/linux/$repo/deb/ stable main" \
		> /etc/apt/sources.list.d/google-chrome.list \
	&& apt-get update \
	&& (apt-get install -y --no-install-recommends google-chrome-stable \
		|| (rm /etc/apt/sources.list.d/google-chrome.list && apt-get update \
			&& apt-get install -y --no-install-recommends chromium)) \
	&& apt-get purge -y gnupg && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
# No saved passwords or cards, no sync: enforced as managed policy (DevTools must stay
# available: the daemon drives Chrome through the DevTools protocol)
COPY daemon/docker/chrome-policy.json /etc/opt/chrome/policies/managed/homebrowser.json
COPY daemon/docker/chrome-policy.json /etc/chromium/policies/managed/homebrowser.json

WORKDIR /app
ENV NODE_ENV=production PROFILE_DIR=/data/profile TZ=UTC
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/daemon/node_modules ./daemon/node_modules
COPY --from=deps /app/protocol ./protocol
COPY protocol/src ./protocol/src
COPY daemon/package.json ./daemon/package.json
COPY daemon/src ./daemon/src
COPY --from=version /version.json ./daemon/version.json
RUN mkdir -p /data && chown node:node /data
USER node
WORKDIR /app/daemon
VOLUME /data
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "src/main.ts"]
