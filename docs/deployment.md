# Deployment Guide

## Frontend on Vercel

- Create or reuse a Vercel project for `frontend/web`.
- Set the project root directory to `frontend/web`.
- Set `FLOWMIND_API_BASE_URL` to the public API gateway URL.
- The frontend uses `src/app/api/[...path]/route.ts` as a same-origin proxy, so browser auth cookies stay on the frontend domain.

## Backend Containers

Build the frontend image:

```bash
docker build -f frontend/web/Dockerfile -t flowmind-web .
```

Build the API gateway image:

```bash
docker build -f backend/services/api-gateway/Dockerfile -t flowmind-api .
```

Build the agent orchestrator image:

```bash
docker build -f backend/services/agent-orchestrator/Dockerfile -t flowmind-agent .
```

## Local Full Stack

1. Copy `deploy/.env.example` to `deploy/.env`.
2. Fill in MongoDB, LiteLLM, and provider credentials.
3. Run `npm run stack:up`.

This starts:

- `web` on `http://127.0.0.1:3000`
- `api-gateway` on `http://127.0.0.1:4300`
- `agent-orchestrator` on `127.0.0.1:4501`
- `litellm` on `http://127.0.0.1:4000`
- `mongodb` on `127.0.0.1:27017`

## Kubernetes

Base manifests live in `deploy/k8s`.

Apply order:

1. `namespace.yaml`
2. `configmap.yaml`
3. `secrets.example.yaml` copied into a real secret file
4. `mongodb.yaml`
5. `litellm.yaml`
6. `agent-orchestrator.yaml`
7. `api-gateway.yaml`
8. `ingress.example.yaml`

The default Kubernetes set covers the backend plane. The active frontend remains on Vercel.

## CI/CD

GitHub Actions now includes:

- `.github/workflows/ci.yml`
  - runs `npm ci` and `npm run build`
- `.github/workflows/docker-publish.yml`
  - builds and publishes `flowmind-api` and `flowmind-agent` images to GHCR on `main`
- `.github/workflows/deploy-vercel.yml`
  - deploys `frontend/web` to Vercel on `main`

Required Vercel repository secrets:

- `VERCEL_TOKEN`
- `VERCEL_ORG_ID`
- `VERCEL_PROJECT_ID`

## Production Order

1. Deploy `agent-orchestrator`.
2. Deploy `api-gateway` with MongoDB, agent host, and LiteLLM credentials.
3. Deploy `frontend/web` on Vercel with `FLOWMIND_API_BASE_URL` pointing at the public API gateway.

## Cookie Strategy

- In local development, keep `FLOWMIND_COOKIE_SAME_SITE=lax` and `FLOWMIND_SECURE_COOKIES=false`.
- In production with Vercel plus a separate API domain, use `FLOWMIND_COOKIE_SAME_SITE=none` and `FLOWMIND_SECURE_COOKIES=true`.
- Set `FLOWMIND_COOKIE_DOMAIN` only if you actually need cross-subdomain cookies.
