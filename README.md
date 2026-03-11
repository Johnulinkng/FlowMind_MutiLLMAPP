# FlowMind Platform

FlowMind is now organized as a production-oriented monorepo:

- `frontend/web`: the active Next.js application deployed to Vercel
- `backend/services/api-gateway`: the public TypeScript gateway for auth, chat, health, and dashboards
- `backend/services/agent-orchestrator`: the private TypeScript microservice for agent planning
- `packages/contracts`: shared TypeScript contracts
- `gateways/litellm`: LiteLLM model routing and provider config
- `deploy`: Docker Compose, Kubernetes, and deployment assets
- `legacy/studio-retired`: archived legacy UI that no longer participates in builds or deploys

## Core Commands

```bash
npm install
npm run dev
npm run build
npm run stack:up
npm run stack:down
```

## Deployment Targets

- `frontend/web` is the active Vercel deployable.
- `backend/services/api-gateway` is the public backend entrypoint.
- `backend/services/agent-orchestrator` stays private behind the gateway.
- LiteLLM and MongoDB are infrastructure dependencies, not frontend concerns.

## Docs

- [Architecture](D:/FLOWMIND/FlowMind_MutiLLMAPP/docs/target-architecture.md)
- [Deployment](D:/FLOWMIND/FlowMind_MutiLLMAPP/docs/deployment.md)
- [Workspace Layout](D:/FLOWMIND/FlowMind_MutiLLMAPP/docs/workspace-architecture.md)
- [LiteLLM Location](D:/FLOWMIND/FlowMind_MutiLLMAPP/gateways/litellm/README.md)
- [Development Guide](D:/FLOWMIND/FlowMind_MutiLLMAPP/DEVELOPMENT_SCOPE.txt)
