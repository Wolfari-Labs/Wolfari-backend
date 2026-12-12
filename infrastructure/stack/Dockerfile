# syntax=docker/dockerfile:1
# Images for compose.stack.yml: the pnpm monorepo is built once, then each app gets its own
# runtime image (same layers, different APP). Build context is the repository root.
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8

FROM ${NODE_IMAGE} AS base
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /repo
RUN corepack enable

# Full workspace with dev dependencies and dist/ of every package. Also runs migrations.
FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches ./patches
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile && pnpm -r --if-present build

FROM build AS prod
RUN pnpm install --offline --frozen-lockfile --prod

FROM ${NODE_IMAGE} AS service
ARG APP
RUN test -n "$APP"
ENV WOLFARI_APP=${APP}
WORKDIR /repo
COPY --from=prod /repo/package.json ./
COPY --from=prod /repo/node_modules ./node_modules
COPY --from=prod /repo/packages ./packages
COPY --from=prod /repo/apps/${APP} ./apps/${APP}
COPY infrastructure/stack/healthcheck.mjs /stack/healthcheck.mjs
USER node
CMD ["sh", "-c", "exec node \"apps/$WOLFARI_APP/dist/main.js\""]
