# syntax=docker/dockerfile:1.7

FROM node:22-alpine AS deps
WORKDIR /app
ENV NODE_OPTIONS="--max-old-space-size=1024"
COPY package.json package-lock.json tsconfig.base.json ./
COPY frontend/web/package.json frontend/web/package.json
COPY frontend/pretext/package.json frontend/pretext/package.json
COPY packages/contracts/package.json packages/contracts/package.json
# Copy pretext source so npm ci can satisfy the file:../pretext workspace reference
COPY frontend/pretext ./frontend/pretext
# Copy contracts source so npm ci can satisfy the file:../../packages/contracts workspace reference
COPY packages/contracts ./packages/contracts
COPY backend/services/api-gateway/package.json backend/services/api-gateway/package.json
COPY backend/services/agent-orchestrator/package.json backend/services/agent-orchestrator/package.json
RUN npm ci
RUN cd frontend/pretext && npm run build:package

FROM node:22-alpine AS build
WORKDIR /app
ENV NODE_OPTIONS="--max-old-space-size=1536"
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/package.json  /app/package-lock.json /app/tsconfig.base.json ./
COPY --from=deps /app/frontend/web/package.json ./frontend/web/package.json
COPY --from=deps /app/frontend/pretext ./frontend/pretext
COPY --from=deps /app/packages/contracts ./packages/contracts
COPY frontend/web ./frontend/web
# Remove any stale Next.js build cache so every Docker build starts fresh
RUN rm -rf frontend/web/.next
# next.config.ts output:"standalone" produces .next/standalone
RUN npm run build --workspace @flowmind/web

FROM node:22-alpine AS runtime
ARG VCS_REF=unknown
ARG BUILD_DATE=unknown
LABEL org.opencontainers.image.revision=$VCS_REF \
      org.opencontainers.image.created=$BUILD_DATE \
      org.opencontainers.image.source-path="frontend/web"
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs && \
    adduser  --system --uid 1001 nextjs

# Standalone bundle: self-contained server with embedded node_modules
COPY --from=build --chown=nextjs:nodejs /app/frontend/web/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /app/frontend/web/.next/static  ./frontend/web/.next/static
# Public assets come from the source tree, not the build output
COPY --from=build --chown=nextjs:nodejs /app/frontend/web/public        ./frontend/web/public

USER nextjs
EXPOSE 3000

CMD ["node", "frontend/web/server.js"]
