# FlowMind Platform

This file is the single source of truth for development on the current FlowMind stack.

## What We Keep

FlowMind is now a small layered monorepo built around a Next.js frontend, a public backend boundary, a private agent service, and infrastructure services behind them:

- `frontend/web`
  - Active Next.js 15 application
  - Only browser-facing UI
  - Owns same-origin proxy routes under `src/app/api`
- `backend/services/api-gateway`
  - Public TypeScript backend
  - Owns auth, session, chat dispatch, health, dashboard aggregation, Mongo access, and model catalog
- `backend/services/agent-orchestrator`
  - Private TypeScript agent service
  - Owns planning, tools, and future DeepAgent-style orchestration
- `packages/contracts`
  - Shared contracts between frontend and backend
- `gateways/litellm`
  - LiteLLM gateway config
  - Owns provider routing, upstream credentials, and model alias mapping
- `deploy`
  - Local Docker Compose and Kubernetes manifests for backend infrastructure

## Request Path

The active runtime path is:

1. Browser -> `frontend/web`
2. Next.js proxy route -> `frontend/web/src/app/api/[...path]/route.ts`
3. Public backend -> `backend/services/api-gateway`
4. Internal services -> `agent-orchestrator`, LiteLLM, MongoDB

Keep this boundary stable:

- The frontend should not know provider names, LiteLLM URLs, or secrets.
- The API gateway is the only public backend contract.
- Agent workflow logic stays in `agent-orchestrator`, not in frontend routes.
- Model/provider switching happens in LiteLLM config before LLM-generated answers, not by hardcoded frontend or agent branching.

## Source Of Truth

When developing against the current scaffold, use these files first:

- Public model IDs and capability flags:
  - `backend/services/api-gateway/src/modules/catalog/model-catalog.ts`
- Real upstream routing:
  - `gateways/litellm/flowmind_proxy.yaml`
- Frontend-to-backend proxy:
  - `frontend/web/src/app/api/[...path]/route.ts`
- Shared API contracts:
  - `packages/contracts/src`

Model change rule:

- Do not hardcode provider model names in frontend or agent logic.
- Keep public `modelId` stable whenever possible.
- Change the LiteLLM mapping first, then align `supportsSearch` and `supportsImage` in `model-catalog.ts`.
- If a public `modelId` changes, also review dashboard aggregation and stored usage data.

## Folder Guide

Use this when deciding where to code:

- UI, page layout, interaction flow:
  - `frontend/web`
- Auth, API behavior, dashboard data, model catalog, persistence:
  - `backend/services/api-gateway`
- Agent workflow, tools, decomposition, orchestration runtime:
  - `backend/services/agent-orchestrator`
- Cross-layer types:
  - `packages/contracts`
- Provider wiring and routing:
  - `gateways/litellm`

Usually ignore:

- `runtime`
  - Local logs and runtime data
- `node_modules`
  - Generated dependencies

## Local Commands

```bash
npm install
npm run dev
npm run build
npm run stack:up
npm run stack:down
npm run stack:restart
npm run stack:status
npm run stack:logs
npm run smoke:stack
```

Local stack ports:

- `frontend/web`: `http://127.0.0.1:3000`
- `api-gateway`: `http://127.0.0.1:4300`
- `agent-orchestrator`: `127.0.0.1:4501`
- `litellm`: `http://127.0.0.1:4000`
- `mongodb`: `127.0.0.1:27017`

## Deployment And Monitoring

- `frontend/web` is the active frontend and should stay stateless.
- `api-gateway` is the public backend entrypoint.
- `agent-orchestrator` stays private behind the gateway.
- LiteLLM and MongoDB are infrastructure services, not frontend concerns.
- The admin/ops monitoring UI is part of the active Next.js app and reads platform state through the gateway.

Important deployment note:

- If `frontend/web` returns `503` on `/api/meta`, check `FLOWMIND_API_BASE_URL` on the frontend deployment first.

## CI/CD And Domain

Current frontend deployment rule:

- Every push to `main` now triggers the Vercel frontend workflow in `.github/workflows/deploy-vercel.yml`.
- The workflow installs dependencies at the monorepo root, then runs `vercel pull`, `vercel build`, and `vercel deploy` from `frontend/web`.

GitHub secrets required for deployment:

- `VERCEL_TOKEN`
- `VERCEL_ORG_ID`
- `VERCEL_PROJECT_ID`

Vercel production env required for the frontend:

- `FLOWMIND_API_BASE_URL`

Custom domain target:

- Primary domain should be `flowmind.love`.
- Optional redirect or secondary domain can be `www.flowmind.love`.

Observed current DNS state on 2026-03-13:

- `flowmind.love` has name servers on Alibaba Cloud DNS (`dns11.hichina.com`, `dns12.hichina.com`).
- `flowmind.love` does not currently resolve to an `A` or `CNAME` record.
- `www.flowmind.love` does not currently exist in DNS.

To bind `flowmind.love` to Vercel, complete both sides:

1. Add `flowmind.love` and `www.flowmind.love` as domains on the Vercel project for `frontend/web`.
2. In Alibaba Cloud DNS, point the apex domain and `www` to the values Vercel asks for.
3. Keep `FLOWMIND_API_BASE_URL` configured in the Vercel production environment so the frontend proxy can reach `api-gateway`.

After DNS is updated, verify:

- `https://flowmind.love`
- `https://www.flowmind.love`
- `https://flowmind.love/api/meta`

## Current Architecture Rule

The current repo is no longer based on the retired static HTML studio.

- Keep all new product work in the active monorepo lanes above.
- Do not reintroduce parallel UI stacks beside Next.js.
- Do not put hard rules or tool-call branching directly into the final agent answer path if that logic belongs in pre-answer orchestration.
- Prefer configurable workflow and routing layers over hardcoded model/provider logic.
