# syntax=docker/dockerfile:1.7

FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY frontend/web/package.json frontend/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY backend/services/api-gateway/package.json backend/services/api-gateway/package.json
COPY backend/services/agent-orchestrator/package.json backend/services/agent-orchestrator/package.json

RUN npm ci

COPY packages/contracts packages/contracts
COPY data/translation-standards data/translation-standards
COPY backend/services/agent-orchestrator backend/services/agent-orchestrator

RUN npm run build --workspace @flowmind/contracts \
 && npm run build --workspace @flowmind/agent-orchestrator \
 && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
ARG VCS_REF=unknown
ARG BUILD_DATE=unknown
LABEL org.opencontainers.image.revision=$VCS_REF \
      org.opencontainers.image.created=$BUILD_DATE \
      org.opencontainers.image.source-path="backend/services/agent-orchestrator"
WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /app/package.json /app/package-lock.json /app/tsconfig.base.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/contracts ./packages/contracts
COPY --from=build /app/data/translation-standards ./data/translation-standards
COPY --from=build /app/backend/services/agent-orchestrator ./backend/services/agent-orchestrator

EXPOSE 4501

CMD ["node", "backend/services/agent-orchestrator/dist/main.js"]
