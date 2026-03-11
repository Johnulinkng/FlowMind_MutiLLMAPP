# syntax=docker/dockerfile:1.7

FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY frontend/web/package.json frontend/web/package.json
COPY backend/services/api-gateway/package.json backend/services/api-gateway/package.json
COPY backend/services/agent-orchestrator/package.json backend/services/agent-orchestrator/package.json

RUN npm ci

COPY frontend/web frontend/web

RUN npm run build --workspace @flowmind/web \
 && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000

COPY --from=build /app/package.json /app/package-lock.json /app/tsconfig.base.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/frontend/web ./frontend/web

EXPOSE 3000

CMD ["npm", "run", "start", "--workspace", "@flowmind/web"]
