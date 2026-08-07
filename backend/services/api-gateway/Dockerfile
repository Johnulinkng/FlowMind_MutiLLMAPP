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
COPY backend/services/agent-orchestrator backend/services/agent-orchestrator
COPY backend/services/api-gateway backend/services/api-gateway

RUN npm run build --workspace @flowmind/contracts \
    && npm run build --workspace @flowmind/api-gateway \
    && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
ARG VCS_REF=unknown
ARG BUILD_DATE=unknown
LABEL org.opencontainers.image.revision=$VCS_REF \
      org.opencontainers.image.created=$BUILD_DATE \
      org.opencontainers.image.source-path="backend/services/api-gateway"
WORKDIR /app
ENV NODE_ENV=production

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        fonts-droid-fallback \
        libreoffice \
        poppler-utils \
        tesseract-ocr \
        fontconfig \
        fonts-noto-cjk \
        fonts-wqy-zenhei \
        fonts-wqy-microhei \
    && fc-cache -f \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/package.json /app/package-lock.json /app/tsconfig.base.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/contracts ./packages/contracts
COPY --from=build /app/backend/services/api-gateway ./backend/services/api-gateway

EXPOSE 4300

CMD ["node", "backend/services/api-gateway/dist/main.js"]
